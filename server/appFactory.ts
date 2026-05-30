/**
 * appFactory.ts — Production wiring that builds a configured GroupThink from the
 * environment (real provider clients + Tavily). Imports providerClients.ts, so it
 * is deliberately kept out of the test graph; tests inject their own factory.
 */

import type { LlmName } from "../shared/types.ts";
import { enabledLlms, tavilyApiKey } from "./config.ts";
import { buildLlms, LLMRouter } from "./core/llmRouter.ts";
import { createDefaultClients } from "./core/providerClients.ts";
import { GroupThink } from "./core/groupthink.ts";
import { WebSearch } from "./core/webSearch.ts";
import { loadSettings, modelMap } from "./core/appSettings.ts";

export interface RunConfig {
  useWebSearch?: boolean;
  searchMaxResults?: number;
  searchFullContent?: boolean;
  /** Which LLM synthesizes the final summary (defaults to the first enabled). */
  synthesisLlm?: string;
  /** Per-LLM model overrides (from the selected tiers). */
  models?: Partial<Record<LlmName, string>>;
}

/** Build a GroupThink using real provider clients for the currently-enabled LLMs. */
export async function createProductionGroupThink(cfg: RunConfig = {}): Promise<GroupThink> {
  const names = enabledLlms();
  if (names.length === 0) {
    throw new Error("No LLMs enabled — set at least one provider API key in .env.");
  }
  const clients = await createDefaultClients(names);
  const router = new LLMRouter(buildLlms({ names, clients, models: cfg.models }));

  const wantSearch = cfg.useWebSearch ?? true;
  const webSearch = wantSearch && tavilyApiKey() ? new WebSearch() : null;

  const synthName = cfg.synthesisLlm && names.includes(cfg.synthesisLlm as typeof names[number])
    ? cfg.synthesisLlm
    : names[0];

  return new GroupThink({
    router,
    synthesisLlm: router.getLlm(synthName),
    webSearch,
    useWebSearch: wantSearch,
    searchMaxResults: cfg.searchMaxResults,
    searchFullContent: cfg.searchFullContent,
  });
}

/** Build a GroupThink from the persisted app settings (read fresh each call). */
export function createGroupThinkFromSettings(): Promise<GroupThink> {
  const s = loadSettings();
  return createProductionGroupThink({
    useWebSearch: s.useWebSearch,
    searchMaxResults: s.searchMaxResults,
    searchFullContent: s.searchFullContent,
    synthesisLlm: s.synthesisLlm ?? undefined,
    models: modelMap(s),
  });
}
