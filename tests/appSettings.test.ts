import { assertEquals } from "@std/assert";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  modelMap,
  normalizeSettings,
  saveSettings,
} from "../server/core/appSettings.ts";

Deno.test("normalizeSettings drops invalid values and clamps", () => {
  const s = normalizeSettings({
    tiers: { claude: "ultra", gpt: "quick" },
    finalSummaryLlm: "not-an-llm",
    searchMaxResults: 999,
    useWebSearch: false,
  });
  assertEquals(s.tiers.claude, DEFAULT_SETTINGS.tiers.claude); // "ultra" rejected
  assertEquals(s.tiers.gpt, "quick"); // valid override kept
  assertEquals(s.finalSummaryLlm, null); // invalid LLM rejected
  assertEquals(s.searchMaxResults, 20); // clamped to max
  assertEquals(s.useWebSearch, false);
});

Deno.test("loadSettings returns defaults when file missing", () => {
  assertEquals(loadSettings("/tmp/groupthink_no_such_settings.json"), DEFAULT_SETTINGS);
});

Deno.test("save then load round-trips", async () => {
  const base = await Deno.makeTempDir({ prefix: "gt_settings_" });
  try {
    const path = `${base}/app_settings.json`;
    const custom = { ...DEFAULT_SETTINGS, useWebSearch: false, finalSummaryLlm: "gpt" as const };
    await saveSettings(custom, path);
    assertEquals(loadSettings(path), custom);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

Deno.test("modelMap resolves tiers to concrete models", () => {
  const map = modelMap({
    ...DEFAULT_SETTINGS,
    tiers: { claude: "high", gpt: "quick", gemini: "quick", deepseek: "medium" },
  });
  assertEquals(map.claude, "claude-sonnet-4-6");
  assertEquals(map.gpt, "gpt-5-nano");
  assertEquals(map.gemini, "gemini-2.5-flash");
  assertEquals(map.deepseek, "deepseek-chat");
});
