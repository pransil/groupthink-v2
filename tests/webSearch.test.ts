import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { searchResultToMarkdown, WebSearch } from "../server/core/webSearch.ts";
import { TopicManager } from "../server/core/topicManager.ts";

/** A fake fetch that returns a Tavily-shaped JSON payload and records the request body. */
function fakeFetch(
  payload: unknown,
  ok = true,
  status = 200,
): { fetchFn: typeof fetch; lastBody: () => unknown } {
  let body: unknown = null;
  const fetchFn = ((_url: string | URL | Request, init?: RequestInit) => {
    body = init?.body ? JSON.parse(init.body as string) : null;
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  // Override ok via status; Response computes ok from status, so set status accordingly.
  void ok;
  return { fetchFn, lastBody: () => body };
}

const SAMPLE = {
  answer: "Qubits are advancing fast.",
  results: [
    {
      title: "Quantum Leap",
      url: "https://example.com/q",
      score: 0.91,
      content: "short snippet",
      raw_content: "the full article text",
    },
  ],
};

Deno.test("search maps Tavily payload into SearchResult", async () => {
  const { fetchFn, lastBody } = fakeFetch(SAMPLE);
  const ws = new WebSearch({ apiKey: "test-key", fetchFn });
  const result = await ws.search("quantum", { maxResults: 3 });

  assert(result.ok);
  assertEquals(result.answer, "Qubits are advancing fast.");
  assertEquals(result.sources.length, 1);
  assertEquals(result.sources[0].url, "https://example.com/q");
  // raw_content preferred over content
  assertEquals(result.sources[0].content, "the full article text");

  const body = lastBody() as Record<string, unknown>;
  assertEquals(body.api_key, "test-key");
  assertEquals(body.max_results, 3);
});

Deno.test("search captures HTTP errors without throwing", async () => {
  const { fetchFn } = fakeFetch({}, false, 500);
  const ws = new WebSearch({ apiKey: "k", fetchFn });
  const result = await ws.search("x");
  assertEquals(result.ok, false);
  assertStringIncludes(result.error ?? "", "HTTP 500");
});

Deno.test("constructor throws when no API key", () => {
  let threw = false;
  try {
    new WebSearch({ apiKey: "" });
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test("searchResultToMarkdown renders answer and sources", () => {
  const md = searchResultToMarkdown({
    query: "quantum",
    answer: "An answer.",
    sources: [{ title: "T", url: "https://u", score: 0.5, content: "body" }],
    fullContent: false,
    error: null,
    ok: true,
  });
  assertStringIncludes(md, "## Web Search: quantum");
  assertStringIncludes(md, "An answer.");
  assertStringIncludes(md, "[T](https://u)");
});

Deno.test("searchAndSave appends discovered URLs to sources.md", async () => {
  const base = await Deno.makeTempDir({ prefix: "gt_ws_" });
  try {
    const topic = await TopicManager.create("Search Topic", "", base);
    const { fetchFn } = fakeFetch(SAMPLE);
    const ws = new WebSearch({ apiKey: "k", fetchFn });
    await ws.searchAndSave("quantum", topic);
    const sources = await topic.readSources();
    assertStringIncludes(sources, "https://example.com/q");
    assertStringIncludes(sources, "Web search");
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
