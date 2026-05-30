import { assertEquals, assertStringIncludes } from "@std/assert";
import { createApp } from "../server/app.ts";
import { GroupThink } from "../server/core/groupthink.ts";
import { fakeRouter } from "./_fakes.ts";

/** Build an app backed by a fake (offline) GroupThink + a temp topics dir. */
async function withApp(
  fn: (app: ReturnType<typeof createApp>, base: string) => Promise<void>,
): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "gt_srv_" });
  try {
    const app = createApp({
      baseDir: base,
      makeGroupThink: () => new GroupThink({ router: fakeRouter(), useWebSearch: false }),
    });
    await fn(app, base);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
}

Deno.test("health check", async () => {
  await withApp(async (app) => {
    const res = await app.request("/api/health");
    assertEquals(res.status, 200);
    assertEquals((await res.json()).ok, true);
  });
});

Deno.test("create then list topics", async () => {
  await withApp(async (app) => {
    const created = await app.request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Quantum Computing", description: "qubits" }),
    });
    assertEquals(created.status, 201);
    const summary = await created.json();
    assertEquals(summary.slug, "quantum-computing");
    assertEquals(summary.name, "Quantum Computing");

    const list = await (await app.request("/api/topics")).json();
    assertEquals(list.length, 1);
    assertEquals(list[0].slug, "quantum-computing");
  });
});

Deno.test("create rejects missing name and duplicates", async () => {
  await withApp(async (app) => {
    const noName = await app.request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assertEquals(noName.status, 400);

    const body = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Dup" }),
    };
    assertEquals((await app.request("/api/topics", body)).status, 201);
    assertEquals((await app.request("/api/topics", body)).status, 409);
  });
});

Deno.test("topic detail and unknown topic 404", async () => {
  await withApp(async (app) => {
    await app.request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Detail Topic", description: "desc" }),
    });
    const detail = await (await app.request("/api/topics/detail-topic")).json();
    assertEquals(detail.slug, "detail-topic");
    assertStringIncludes(detail.topic, "# Detail Topic");
    assertEquals(detail.iterations, []);

    assertEquals((await app.request("/api/topics/nope")).status, 404);
  });
});

Deno.test("run streams SSE events including per-model results", async () => {
  await withApp(async (app) => {
    await app.request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Run Topic" }),
    });

    const res = await app.request("/api/topics/run-topic/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "What is quantum supremacy?" }),
    });
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("content-type") ?? "", "text/event-stream");

    const text = await res.text();
    // SSE frames carry the event name and JSON data.
    assertStringIncludes(text, "event: iteration_started");
    assertStringIncludes(text, "event: llm_done");
    assertStringIncludes(text, "event: summary_done");
    assertStringIncludes(text, "event: iteration_done");
    // The fake router has two LLMs × two phases = four llm_done frames.
    assertEquals(text.match(/event: llm_done/g)?.length, 4);
  });
});

Deno.test("run requires a query", async () => {
  await withApp(async (app) => {
    await app.request("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "NoQuery" }),
    });
    const res = await app.request("/api/topics/noquery/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assertEquals(res.status, 400);
  });
});
