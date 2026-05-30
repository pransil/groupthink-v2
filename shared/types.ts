/**
 * shared/types.ts — DTOs shared by the Deno server and the React web client.
 *
 * These are plain serializable shapes (no methods) so they cross the HTTP/SSE
 * boundary cleanly. Derived values like `ok` and `costUsd` are computed on the
 * server and sent as concrete fields.
 */

/** The four supported LLM services. */
export type LlmName = "claude" | "gpt" | "gemini" | "deepseek";

export const LLM_NAMES: readonly LlmName[] = [
  "claude",
  "gpt",
  "gemini",
  "deepseek",
];

/** Which phase of a GroupThink iteration produced a given response/cost record. */
export type Phase = "initial" | "groupthink" | "synthesis";

/** A single LLM's response to one prompt. Errors are captured, never thrown. */
export interface LlmResponse {
  llm: LlmName;
  content: string;
  /** Wall-clock seconds the call took. */
  elapsed: number;
  /** Present only on failure; when set, `ok` is false. */
  error: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Derived: error === null. */
  ok: boolean;
  /** Derived: estimated USD cost from token counts and model pricing. */
  costUsd: number;
}

/** A single source returned by Tavily. */
export interface SearchSource {
  title: string;
  url: string;
  score: number;
  content: string;
}

/** Result of one web search (never throws; failures land in `error`). */
export interface SearchResult {
  query: string;
  answer: string | null;
  sources: SearchSource[];
  /** Whether full article text (vs. snippets) was requested. */
  fullContent: boolean;
  error: string | null;
  ok: boolean;
}

/** One accumulated usage/cost record, persisted to a topic's costs.json. */
export interface UsageRecord {
  llm: LlmName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  timestamp: string;
  iteration: number;
  phase: Phase;
}

/** The outcome of a full GroupThink iteration. */
export interface IterationResult {
  iteration: number;
  topicSlug: string;
  query: string;
  initialResponses: LlmResponse[];
  groupthinkResponses: LlmResponse[];
  searchResult: SearchResult | null;
  /** label -> absolute file path written this iteration. */
  files: Record<string, string>;
  summary: string;
  errors: string[];
  ok: boolean;
}

/** Lightweight topic listing for the sidebar. */
export interface TopicSummary {
  slug: string;
  name: string;
  currentIteration: number;
  totalCostUsd: number;
}

/**
 * Server-Sent Events emitted while an iteration runs, so the UI can update
 * incrementally. Consumed in Phase 3/4; defined here as the shared contract.
 */
export type IterationEvent =
  | { type: "iteration_started"; iteration: number; topicSlug: string }
  | { type: "search_started"; query: string }
  | { type: "search_done"; result: SearchResult }
  | { type: "phase_started"; phase: Phase }
  | { type: "llm_done"; phase: Phase; response: LlmResponse }
  | { type: "summary_done"; summary: string }
  | { type: "iteration_done"; result: IterationResult }
  | { type: "error"; message: string };
