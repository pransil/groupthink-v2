import { assert, assertEquals, assertRejects } from "@std/assert";
import { SessionManager } from "../server/core/sessionManager.ts";
import { GroupThink } from "../server/core/groupthink.ts";
import { TopicManager } from "../server/core/topicManager.ts";
import { fakeRouter } from "./_fakes.ts";

async function withManager(
  fn: (sm: SessionManager, base: string) => Promise<void>,
): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "gt_sess_" });
  try {
    const sm = new SessionManager(
      () => new GroupThink({ router: fakeRouter(), useWebSearch: false }),
      { baseDir: base },
    );
    await fn(sm, base);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
}

Deno.test("openOrCreate creates then reuses a session", async () => {
  await withManager(async (sm, base) => {
    const s1 = await sm.openOrCreate("My Topic", "desc");
    assertEquals(s1.slug, "my-topic");
    assert(TopicManager.listAll(base).some((t) => t.slug === "my-topic"));
    const s2 = await sm.openOrCreate("My Topic");
    assertEquals(s1, s2);
    assertEquals(sm.openSlugs, ["my-topic"]);
  });
});

Deno.test("runIteration drives state idle -> running -> idle and notifies", async () => {
  await withManager(async (sm) => {
    const session = await sm.openOrCreate("State Topic");
    const states: string[] = [];
    sm.addListener((s) => states.push(s.state));

    assertEquals(session.state, "idle");
    const result = await sm.runIteration(session, "q");

    assert(result.ok);
    assertEquals(session.state, "idle");
    assertEquals(session.lastResult, result);
    // saw the running transition then back to idle
    assert(states.includes("running"));
    assertEquals(states[states.length - 1], "idle");
  });
});

Deno.test("runIteration rejects a re-entrant run", async () => {
  await withManager(async (sm) => {
    const session = await sm.openOrCreate("Busy Topic");
    session.state = "running"; // simulate an in-flight run
    await assertRejects(() => sm.runIteration(session, "q"), Error, "already running");
  });
});

Deno.test("a failing GroupThink puts the session into error state", async () => {
  const base = await Deno.makeTempDir({ prefix: "gt_sess_err_" });
  try {
    const sm = new SessionManager(
      () => {
        throw new Error("factory blew up");
      },
      { baseDir: base },
    );
    const session = await sm.openOrCreate("Err Topic");
    const result = await sm.runIteration(session, "q");
    assertEquals(result.ok, false);
    assertEquals(session.state, "error");
    assertEquals(session.errorMessage, "factory blew up");
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
