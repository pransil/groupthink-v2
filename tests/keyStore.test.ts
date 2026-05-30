import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { keyStatus, setKeys } from "../server/core/keyStore.ts";

/** Run `fn` with the touched key env vars snapshotted and restored afterwards. */
async function withCleanKeys(fn: (envPath: string) => Promise<void>): Promise<void> {
  const vars = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "TAVILY_API_KEY"];
  const saved = vars.map((v) => [v, Deno.env.get(v)] as const);
  for (const v of vars) Deno.env.delete(v);
  const base = await Deno.makeTempDir({ prefix: "gt_keys_" });
  try {
    await fn(`${base}/.env`);
  } finally {
    await Deno.remove(base, { recursive: true });
    for (const [v, val] of saved) {
      Deno.env.delete(v);
      if (val !== undefined) Deno.env.set(v, val);
    }
  }
}

Deno.test("setKeys writes .env, updates live env, and reports status", async () => {
  await withCleanKeys(async (envPath) => {
    assertEquals(keyStatus().anthropic, false);

    const status = await setKeys({ anthropic: "sk-test", tavily: "tvly-test" }, envPath);
    assertEquals(status.anthropic, true);
    assertEquals(status.tavily, true);
    assertEquals(Deno.env.get("ANTHROPIC_API_KEY"), "sk-test");

    const written = await Deno.readTextFile(envPath);
    assertStringIncludes(written, "ANTHROPIC_API_KEY=sk-test");
    assertStringIncludes(written, "TAVILY_API_KEY=tvly-test");
  });
});

Deno.test("setKeys preserves unrelated lines and replaces existing", async () => {
  await withCleanKeys(async (envPath) => {
    await Deno.writeTextFile(envPath, "# comment\nOPENAI_API_KEY=old\nGROUPTHINK_TOPICS_DIR=/x\n");
    await setKeys({ openai: "new" }, envPath);
    const written = await Deno.readTextFile(envPath);
    assertStringIncludes(written, "# comment");
    assertStringIncludes(written, "GROUPTHINK_TOPICS_DIR=/x");
    assertStringIncludes(written, "OPENAI_API_KEY=new");
    assert(!written.includes("OPENAI_API_KEY=old"));
  });
});

Deno.test("empty value clears a key", async () => {
  await withCleanKeys(async (envPath) => {
    await setKeys({ anthropic: "sk-test" }, envPath);
    assertEquals(keyStatus().anthropic, true);
    await setKeys({ anthropic: "" }, envPath);
    assertEquals(keyStatus().anthropic, false);
    assertEquals(Deno.env.get("ANTHROPIC_API_KEY"), undefined);
  });
});
