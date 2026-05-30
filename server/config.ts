/**
 * config.ts — Central configuration for Groupthink.
 *
 * API keys are read from the environment (load a .env with `deno run --env-file`).
 * The app enables only the LLMs whose key is present, so partial setups work.
 *
 * Env is read lazily through small accessor functions rather than frozen at import
 * time, so tests can set GROUPTHINK_TOPICS_DIR / keys per-case without re-importing.
 */

import { fromFileUrl, join, resolve } from "@std/path";
import type { LlmName } from "../shared/types.ts";

// ── Paths ────────────────────────────────────────────────────────────────────

/** The rewrite root (where .env and app_settings.json live). */
export function dataDir(): string {
  return fromFileUrl(new URL("..", import.meta.url));
}

/** Path to the .env file. */
export function envFile(): string {
  return join(dataDir(), ".env");
}

/** Path to the persisted app settings. */
export function settingsFile(): string {
  return join(dataDir(), "app_settings.json");
}

/** Default topics dir: ./topics at the rewrite root (two levels up from this file). */
const DEFAULT_TOPICS_DIR = fromFileUrl(new URL("../topics", import.meta.url));

/** Where all topic directories live; override with GROUPTHINK_TOPICS_DIR. */
export function topicsDir(): string {
  const override = Deno.env.get("GROUPTHINK_TOPICS_DIR");
  return override ? resolve(override) : DEFAULT_TOPICS_DIR;
}

// ── API keys ─────────────────────────────────────────────────────────────────

export function apiKey(name: LlmName): string {
  switch (name) {
    case "claude":
      return Deno.env.get("ANTHROPIC_API_KEY") ?? "";
    case "gpt":
      return Deno.env.get("OPENAI_API_KEY") ?? "";
    case "gemini":
      return Deno.env.get("GEMINI_API_KEY") ?? Deno.env.get("GOOGLE_API_KEY") ??
        "";
    case "deepseek":
      return Deno.env.get("DEEPSEEK_API_KEY") ?? "";
  }
}

export function tavilyApiKey(): string {
  return Deno.env.get("TAVILY_API_KEY") ?? "";
}

/** DeepSeek speaks the OpenAI-compatible API at this base URL. */
export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

// ── Model tiers ──────────────────────────────────────────────────────────────
// Three quality/cost tiers per LLM:
//   "high"   — deep-thinking / most capable (thinking budgets applied elsewhere)
//   "medium" — standard capable model
//   "quick"  — fast and cheap, still strong
export type Tier = "high" | "medium" | "quick";

export const MODEL_TIERS: Record<LlmName, Record<Tier, string>> = {
  claude: {
    high: "claude-sonnet-4-6", // extended thinking: high budget
    medium: "claude-sonnet-4-6", // extended thinking: medium budget
    quick: "claude-haiku-4-5-20251001", // no thinking
  },
  gpt: {
    high: "gpt-5",
    medium: "gpt-5-mini",
    quick: "gpt-5-nano",
  },
  gemini: {
    high: "gemini-3.1-pro-preview",
    medium: "gemini-2.5-pro",
    quick: "gemini-2.5-flash",
  },
  deepseek: {
    high: "deepseek-reasoner", // R1
    medium: "deepseek-chat", // V3
    quick: "deepseek-chat", // V3
  },
};

/** Default model per LLM (env override falls back to the tier default). */
export function defaultModel(name: LlmName): string {
  const tierDefaults: Record<LlmName, string> = {
    claude: MODEL_TIERS.claude.high,
    gpt: MODEL_TIERS.gpt.high,
    gemini: MODEL_TIERS.gemini.medium,
    deepseek: MODEL_TIERS.deepseek.high,
  };
  const envVar: Record<LlmName, string> = {
    claude: "CLAUDE_MODEL",
    gpt: "GPT_MODEL",
    gemini: "GEMINI_MODEL",
    deepseek: "DEEPSEEK_MODEL",
  };
  return Deno.env.get(envVar[name]) ?? tierDefaults[name];
}

// ── Pricing ──────────────────────────────────────────────────────────────────
// Cost per 1M tokens as [inputUsd, outputUsd]. Approximate — for display estimates
// only, not billing. Verify against each provider's pricing page.
export const MODEL_PRICING: Record<string, [number, number]> = {
  // Claude
  "claude-sonnet-4-6": [3.0, 15.0],
  "claude-haiku-4-5-20251001": [0.8, 4.0],
  "claude-haiku-4-5": [0.8, 4.0],
  "claude-opus-4-7": [15.0, 75.0],
  "claude-opus-4-5": [15.0, 75.0],
  // GPT
  "gpt-5": [25.0, 75.0],
  "gpt-5-mini": [2.0, 8.0],
  "gpt-5-nano": [0.3, 1.2],
  "o3": [10.0, 40.0],
  "gpt-4o": [2.5, 10.0],
  "gpt-4o-mini": [0.15, 0.6],
  // Gemini
  "gemini-3.1-pro-preview": [3.0, 12.0],
  "gemini-2.5-pro": [1.25, 5.0],
  "gemini-2.5-flash": [0.075, 0.3],
  "gemini-2.0-flash": [0.075, 0.3],
  // DeepSeek
  "deepseek-reasoner": [0.55, 2.19],
  "deepseek-chat": [0.14, 0.28],
};

/** Estimated USD cost for the given token counts; 0 for unknown models. */
export function tokenCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return 0;
  const [inputPrice, outputPrice] = pricing;
  return (inputTokens * inputPrice + outputTokens * outputPrice) / 1_000_000;
}

// ── Generation defaults ────────────────────────────────────────────────────────

export function maxTokens(): number {
  return Number(Deno.env.get("MAX_TOKENS") ?? "4096");
}

export function temperature(): number {
  return Number(Deno.env.get("TEMPERATURE") ?? "0.7");
}

// ── Enabled LLMs ────────────────────────────────────────────────────────────────

/** LLMs with a key present — the only ones safe to dispatch to. */
export function enabledLlms(): LlmName[] {
  return (["claude", "gpt", "gemini", "deepseek"] as LlmName[]).filter((n) => apiKey(n) !== "");
}

/** Human-readable warnings for any missing keys. */
export function validate(): string[] {
  const warnings: string[] = [];
  if (!apiKey("claude")) {
    warnings.push("ANTHROPIC_API_KEY not set — Claude disabled.");
  }
  if (!apiKey("gpt")) warnings.push("OPENAI_API_KEY not set — GPT disabled.");
  if (!apiKey("gemini")) {
    warnings.push("GEMINI_API_KEY not set — Gemini disabled.");
  }
  if (!apiKey("deepseek")) {
    warnings.push("DEEPSEEK_API_KEY not set — DeepSeek disabled.");
  }
  if (!tavilyApiKey()) {
    warnings.push("TAVILY_API_KEY not set — web search disabled.");
  }
  return warnings;
}
