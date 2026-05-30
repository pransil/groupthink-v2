import { assert, assertEquals } from "@std/assert";
import { createApp } from "../server/app.ts";
import { GroupThink } from "../server/core/groupthink.ts";
import { fakeRouter } from "./_fakes.ts";

async function withApp(
  fn: (
    app: ReturnType<typeof createApp>,
    paths: { settingsPath: string; envPath: string },
  ) => Promise<void>,
): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "gt_settings_route_" });
  const settingsPath = `${base}/app_settings.json`;
  const envPath = `${base}/.env`;
  // Snapshot a key var the keys test will touch.
  const savedDeepseek = Deno.env.get("DEEPSEEK_API_KEY");
  Deno.env.delete("DEEPSEEK_API_KEY");
  try {
    const app = createApp({
      baseDir: base,
      settingsPath,
      envPath,
      makeGroupThink: () => new GroupThink({ router: fakeRouter(), useWebSearch: false }),
    });
    await fn(app, { settingsPath, envPath });
  } finally {
    await Deno.remove(base, { recursive: true });
    Deno.env.delete("DEEPSEEK_API_KEY");
    if (savedDeepseek !== undefined) Deno.env.set("DEEPSEEK_API_KEY", savedDeepseek);
  }
}

Deno.test("GET settings returns status, tiers, and defaults", async () => {
  await withApp(async (app) => {
    const data = await (await app.request("/api/settings")).json();
    assertEquals(typeof data.keys.anthropic, "boolean");
    assert(Array.isArray(data.allLlms));
    assertEquals(data.tiers.claude.high, "claude-sonnet-4-6");
    assertEquals(data.settings.useWebSearch, true);
  });
});

Deno.test("PUT settings persists normalized values", async () => {
  await withApp(async (app) => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ useWebSearch: false, tiers: { gpt: "quick", claude: "bogus" } }),
    });
    const data = await res.json();
    assertEquals(data.settings.useWebSearch, false);
    assertEquals(data.settings.tiers.gpt, "quick");
    assertEquals(data.settings.tiers.claude, "high"); // bogus rejected → default

    // Persisted: a fresh GET reflects it.
    const after = await (await app.request("/api/settings")).json();
    assertEquals(after.settings.useWebSearch, false);
    assertEquals(after.settings.tiers.gpt, "quick");
  });
});

Deno.test("PUT keys updates status and enabled LLMs", async () => {
  await withApp(async (app) => {
    const res = await app.request("/api/settings/keys", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deepseek: "sk-deepseek" }),
    });
    const data = await res.json();
    assertEquals(data.keys.deepseek, true);
    assert(data.enabledLlms.includes("deepseek"));
  });
});
