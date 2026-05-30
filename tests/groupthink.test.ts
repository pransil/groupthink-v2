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
import { TopicManager } from "../server/core/topicManager.ts";
import type { IterationEvent } from "../shared/types.ts";
import { fakeRouter } from "./_fakes.ts";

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
