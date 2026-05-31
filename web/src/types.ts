// Frontend copy of the server's API contract (mirrors ../../shared/types.ts).

export type LlmName = "claude" | "gpt" | "gemini" | "deepseek";
export type Phase = "initial" | "groupthink" | "synthesis";

export interface LlmResponse {
  llm: LlmName;
  content: string;
  elapsed: number;
  error: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  ok: boolean;
  costUsd: number;
}

export interface SearchSource {
  title: string;
  url: string;
  score: number;
  content: string;
}

export interface SearchResult {
  query: string;
  answer: string | null;
  sources: SearchSource[];
  fullContent: boolean;
  error: string | null;
  ok: boolean;
}

export interface IterationResult {
  iteration: number;
  topicSlug: string;
  query: string;
  initialResponses: LlmResponse[];
  groupthinkResponses: LlmResponse[];
  searchResult: SearchResult | null;
  files: Record<string, string>;
  summary: string;
  errors: string[];
  ok: boolean;
}

export interface TopicSummary {
  slug: string;
  name: string;
  currentIteration: number;
  totalCostUsd: number;
}

export interface TopicDetail {
  slug: string;
  name: string;
  topic: string;
  sources: string;
  iterations: number[];
  totalCostUsd: number;
  costByLlm: Partial<Record<LlmName, number>>;
}

export type Tier = "high" | "medium" | "quick";
export type KeyName = "anthropic" | "openai" | "gemini" | "deepseek" | "tavily";

export interface AppSettings {
  tiers: Record<LlmName, Tier>;
  finalSummaryLlm: LlmName | null;
  useWebSearch: boolean;
  searchMaxResults: number;
  searchFullContent: boolean;
}

export interface SettingsSnapshot {
  keys: Record<KeyName, boolean>;
  enabledLlms: LlmName[];
  allLlms: LlmName[];
  tiers: Record<LlmName, Record<Tier, string>>;
  webSearchAvailable: boolean;
  settings: AppSettings;
}

export type IterationEvent =
  | { type: "iteration_started"; iteration: number; topicSlug: string }
  | { type: "search_started"; query: string }
  | { type: "search_done"; result: SearchResult }
  | { type: "phase_started"; phase: Phase }
  | { type: "llm_done"; phase: Phase; response: LlmResponse }
  | { type: "summary_done"; summary: string }
  | { type: "iteration_done"; result: IterationResult }
  | { type: "error"; message: string };
