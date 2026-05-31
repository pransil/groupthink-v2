import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import {
  GroupThink,
  GROUPTHINK_SYSTEM,
  RESEARCH_SYSTEM,
  SYNTHESIS_SYSTEM,
  WEB_GROUNDING_NOTICE,
} from "../server/core/groupthink.ts";
import { WebSearch } from "../server/core/webSearch.ts";
import type { BaseLLM } from "../server/core/llmRouter.ts";
import { TopicManager } from "../server/core/topicManager.ts";
import type { IterationEvent } from "../shared/types.ts";
import { fakeRouter } from "./_fakes.ts";

/** A stand-in decision LLM that always returns the given JSON content. */
function fakeDecisionLlm(json: string): BaseLLM {
  return {
    name: "gemini",
    model: "fake-decider",
    query: () =>
      Promise.resolve({
        llm: "gemini",
        model: "fake-decider",
        content: json,
        elapsed: 0,
        error: null,
        ok: true,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      }),
  };
}

/** A Tavily fetch double that records whether it was called. */
function trackingSearch() {
  const calls: string[] = [];
  const fetchFn = ((_url: string | URL | Request, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)).query);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          answer: "Live answer.",
          results: [{ title: "T", url: "https://src", score: 0.8, content: "snippet" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  }) as typeof fetch;
  return { calls, webSearch: new WebSearch({ apiKey: "k", fetchFn }) };
}

async function withTopic(fn: (topic: TopicManager) => Promise<void>): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "gt_run_" });
  try {
    const topic = await TopicManager.create("Quantum Research", "About qubits", base);
    await fn(topic);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
}

Deno.test("run writes all iteration files and a summary (no web search)", async () => {
  await withTopic(async (topic) => {
    const gt = new GroupThink({ router: fakeRouter(), useWebSearch: false });
    const result = await gt.run(topic, "What is quantum supremacy?");

    assert(result.ok, `expected ok, got errors: ${result.errors.join("; ")}`);
    assertEquals(result.iteration, 1);
    assertEquals(result.summary, "claude says hi");
    assertEquals(result.searchResult, null);

    for (const label of ["claude", "gpt", "groupthink_input", "groupthink_claude", "summary"]) {
      assert(label in result.files, `missing file label: ${label}`);
      assert(existsSync(result.files[label]));
    }
    // costs.json was written
    assert(existsSync(`${topic.dir}/costs.json`));

    const summaryMd = await topic.readIterFile(1, "summary");
    assertStringIncludes(summaryMd ?? "", "claude says hi");
  });
});

Deno.test("run emits ordered progress events", async () => {
  await withTopic(async (topic) => {
    const events: IterationEvent[] = [];
    const gt = new GroupThink({ router: fakeRouter(), useWebSearch: false });
    await gt.run(topic, "q", { onEvent: (e) => events.push(e) });

    const types = events.map((e) => e.type);
    assertEquals(types[0], "iteration_started");
    assertEquals(types[types.length - 1], "iteration_done");
    assert(types.includes("phase_started"));
    assert(types.includes("summary_done"));
    // two LLMs × two phases = four llm_done events
    assertEquals(types.filter((t) => t === "llm_done").length, 4);
  });
});

Deno.test("run grounds in web search when enabled", async () => {
  await withTopic(async (topic) => {
    const fetchFn = ((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            answer: "Live answer.",
            results: [{ title: "T", url: "https://src", score: 0.8, content: "snippet" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )) as typeof fetch;

    const events: IterationEvent[] = [];
    const gt = new GroupThink({
      router: fakeRouter(),
      webSearch: new WebSearch({ apiKey: "k", fetchFn }),
      useWebSearch: true,
    });
    const result = await gt.run(topic, "latest qubit news", { onEvent: (e) => events.push(e) });

    assert(result.searchResult?.ok);
    assertEquals(result.searchResult?.sources[0].url, "https://src");
    assert(events.some((e) => e.type === "search_started"));
    assert(events.some((e) => e.type === "search_done"));
    // sources.md gained the discovered URL
    assertStringIncludes(await topic.readSources(), "https://src");
  });
});

Deno.test("auto-search skips the web when the decider says it isn't needed", async () => {
  await withTopic(async (topic) => {
    const { calls, webSearch } = trackingSearch();
    const events: IterationEvent[] = [];
    const gt = new GroupThink({
      router: fakeRouter(),
      webSearch,
      useWebSearch: true,
      searchDecisionLlm: fakeDecisionLlm('{"search": false, "query": ""}'),
    });
    const result = await gt.run(topic, "What is a qubit, conceptually?", {
      onEvent: (e) => events.push(e),
    });

    assertEquals(calls.length, 0, "Tavily should not be called");
    assertEquals(result.searchResult, null);
    assert(!events.some((e) => e.type === "search_started"));
  });
});

Deno.test("auto-search uses the decider's optimized query when needed", async () => {
  await withTopic(async (topic) => {
    const { calls, webSearch } = trackingSearch();
    const events: IterationEvent[] = [];
    const gt = new GroupThink({
      router: fakeRouter(),
      webSearch,
      useWebSearch: true,
      searchDecisionLlm: fakeDecisionLlm('{"search": true, "query": "qubit breakthroughs 2026"}'),
    });
    await gt.run(topic, "any recent qubit news?", { onEvent: (e) => events.push(e) });

    assertEquals(calls, ["qubit breakthroughs 2026"]);
    const started = events.find((e) => e.type === "search_started");
    assert(started && started.type === "search_started");
    assertEquals(started.query, "qubit breakthroughs 2026");
  });
});

Deno.test("explicit webSearchQuery forces a search and bypasses the decider", async () => {
  await withTopic(async (topic) => {
    const { calls, webSearch } = trackingSearch();
    const gt = new GroupThink({
      router: fakeRouter(),
      webSearch,
      useWebSearch: true,
      // Decider would say no, but the explicit query wins.
      searchDecisionLlm: fakeDecisionLlm('{"search": false, "query": ""}'),
    });
    await gt.run(topic, "concept question", { webSearchQuery: "forced query" });
    assertEquals(calls, ["forced query"]);
  });
});

Deno.test("final-summary LLM is used and receives both rounds of responses", async () => {
  await withTopic(async (topic) => {
    let captured = "";
    const finalSummaryLlm: BaseLLM = {
      name: "claude",
      model: "summarizer",
      query: (prompt: string) => {
        captured = prompt;
        return Promise.resolve({
          llm: "claude",
          model: "summarizer",
          content: "FINAL SUMMARY",
          elapsed: 0,
          error: null,
          ok: true,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        });
      },
    };
    const gt = new GroupThink({ router: fakeRouter(), useWebSearch: false, finalSummaryLlm });
    const result = await gt.run(topic, "q");

    assertEquals(result.summary, "FINAL SUMMARY");
    assertStringIncludes(captured, "Round 1 — Initial Responses");
    assertStringIncludes(captured, "Round 2 — GroupThink Responses");
  });
});

Deno.test("prompts encode citation, structure, and anti-convergence guidance", () => {
  // Research pass asks for verifiable sources, confidence labels, open questions.
  assertStringIncludes(RESEARCH_SYSTEM, "## Sources");
  assertStringIncludes(RESEARCH_SYSTEM, "Open Questions");
  assertStringIncludes(RESEARCH_SYSTEM, "Established:");

  // GroupThink pass resists consensus-smoothing and preserves minority views.
  assertStringIncludes(GROUPTHINK_SYSTEM, "Do NOT simply merge");
  assertStringIncludes(GROUPTHINK_SYSTEM, "minority");

  // Synthesis preserves disagreement and lists sources.
  assertStringIncludes(SYNTHESIS_SYSTEM, "## Open Questions");
  assertStringIncludes(SYNTHESIS_SYSTEM, "## Sources");
  assertStringIncludes(SYNTHESIS_SYSTEM, "disagreement");

  // Grounding notice trusts recency but keeps source-criticism (not absolute deference).
  assertStringIncludes(WEB_GROUNDING_NOTICE, "Weigh source quality");
  assertStringIncludes(WEB_GROUNDING_NOTICE, "disagree");
});

Deno.test("next run increments the iteration number", async () => {
  await withTopic(async (topic) => {
    const gt = new GroupThink({ router: fakeRouter(), useWebSearch: false });
    await gt.run(topic, "first");
    const second = await gt.run(topic, "second");
    assertEquals(second.iteration, 2);
    assert(existsSync(topic.iterFile(2, "summary")));
  });
});
