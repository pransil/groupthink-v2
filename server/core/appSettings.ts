/**
 * appSettings.ts — User-tunable run settings, persisted to app_settings.json.
 *
 * Controls which model tier each LLM uses, which LLM synthesizes the summary,
 * and web-search behavior. Read lazily and merged over defaults so a partial or
 * older settings file still loads cleanly.
 */

import { existsSync } from "@std/fs";
import type { LlmName } from "../../shared/types.ts";
import { MODEL_TIERS, settingsFile, type Tier } from "../config.ts";

export interface AppSettings {
  /** Selected quality/cost tier per LLM. */
  tiers: Record<LlmName, Tier>;
  /**
   * Which LLM writes the final summary from both rounds of responses.
   * null = auto (first enabled). Defaults to Anthropic/Claude.
   */
  finalSummaryLlm: LlmName | null;
  useWebSearch: boolean;
  searchMaxResults: number;
  searchFullContent: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  // gpt defaults to "medium" (gpt-5-mini): gpt-5 ("high") costs ~10x the others
  // per token, so it would dominate the cost of a run.
  tiers: { claude: "high", gpt: "medium", gemini: "medium", deepseek: "high" },
  finalSummaryLlm: "claude",
  useWebSearch: true,
  searchMaxResults: 5,
  searchFullContent: false,
};

const VALID_TIERS: Tier[] = ["high", "medium", "quick"];
const LLMS: LlmName[] = ["claude", "gpt", "gemini", "deepseek"];

/** Merge a partial/untrusted object over the defaults, dropping invalid values. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = (raw ?? {}) as Partial<AppSettings>;
  const tiers = { ...DEFAULT_SETTINGS.tiers };
  if (r.tiers && typeof r.tiers === "object") {
    for (const llm of LLMS) {
      const t = (r.tiers as Record<string, unknown>)[llm];
      if (typeof t === "string" && VALID_TIERS.includes(t as Tier)) tiers[llm] = t as Tier;
    }
  }
  const finalSummaryLlm = r.finalSummaryLlm && LLMS.includes(r.finalSummaryLlm)
    ? r.finalSummaryLlm
    : null;
  return {
    tiers,
    finalSummaryLlm,
    useWebSearch: typeof r.useWebSearch === "boolean"
      ? r.useWebSearch
      : DEFAULT_SETTINGS.useWebSearch,
    searchMaxResults: Number.isInteger(r.searchMaxResults) && (r.searchMaxResults as number) > 0
      ? Math.min(r.searchMaxResults as number, 20)
      : DEFAULT_SETTINGS.searchMaxResults,
    searchFullContent: typeof r.searchFullContent === "boolean"
      ? r.searchFullContent
      : DEFAULT_SETTINGS.searchFullContent,
  };
}

export function loadSettings(path: string = settingsFile()): AppSettings {
  if (!existsSync(path)) return { ...DEFAULT_SETTINGS };
  try {
    return normalizeSettings(JSON.parse(Deno.readTextFileSync(path)));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(
  settings: AppSettings,
  path: string = settingsFile(),
): Promise<void> {
  await Deno.writeTextFile(path, JSON.stringify(settings, null, 2));
}

/** Resolve the selected tier for each LLM into a concrete model string. */
export function modelMap(settings: AppSettings): Partial<Record<LlmName, string>> {
  const map: Partial<Record<LlmName, string>> = {};
  for (const llm of LLMS) {
    map[llm] = MODEL_TIERS[llm][settings.tiers[llm]];
  }
  return map;
}
