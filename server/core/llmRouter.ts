/**
 * llmRouter.ts — Dispatch research queries to multiple LLMs concurrently.
 *
 * Each provider is a class implementing BaseLLM:
 *     query(prompt, system?) => Promise<LlmResponse>
 *
 * LLMRouter fans out to all enabled LLMs in parallel with Promise.all.
 *
 * Testability: each class talks to a minimal injected *client* interface that the
 * real provider SDKs satisfy structurally. Tests pass fakes, so the suite runs
 * offline with no API keys. The real SDKs are only pulled in by the lazy
 * `createDefaultClient` factory (dynamic import), keeping them out of the static
 * graph used by tests.
 */

import type { LlmName, LlmResponse } from "../../shared/types.ts";
import { defaultModel, maxTokens, temperature, tokenCost } from "../config.ts";

// Models that require max_completion_tokens (not max_tokens) and reject temperature.
const GPT_COMPLETION_TOKEN_MODELS = new Set([
  "o1",
  "o1-mini",
  "o3",
  "o3-mini",
  "o4-mini",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano",
]);

// Reasoning models spend max_completion_tokens on hidden reasoning *before* any
// visible output. A small budget (e.g. MAX_TOKENS=4096) can be fully consumed by
// reasoning, leaving an empty answer with finish_reason="length". Give them a
// generous floor so reasoning + the visible answer both fit.
const GPT_REASONING_HEADROOM = 12000;
const GPT_REASONING_MIN_COMPLETION_TOKENS = 16000;

// Newer OpenAI models use the "developer" role instead of "system".
const GPT_DEVELOPER_ROLE_MODELS = new Set([
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4.1-nano",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano",
]);

// ── Minimal provider client interfaces (real SDKs satisfy these structurally) ──

export interface ClaudeClient {
  messages: {
    create(params: Record<string, unknown>): Promise<{
      content: Array<{ type: string; text?: string }>;
      usage: { input_tokens: number; output_tokens: number };
    }>;
  };
}

export interface OpenAiClient {
  chat: {
    completions: {
      create(params: Record<string, unknown>): Promise<{
        choices: Array<{
          message: { content: string | null; refusal?: string | null };
          finish_reason?: string;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
      }>;
    };
  };
}

export interface GeminiClient {
  models: {
    generateContent(params: Record<string, unknown>): Promise<{
      text?: string;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    }>;
  };
}

// ── Response helpers ───────────────────────────────────────────────────────────

function makeResponse(
  llm: LlmName,
  model: string,
  start: number,
  fields: { content: string; inputTokens: number; outputTokens: number },
): LlmResponse {
  return {
    llm,
    model,
    content: fields.content,
    inputTokens: fields.inputTokens,
    outputTokens: fields.outputTokens,
    elapsed: (performance.now() - start) / 1000,
    error: null,
    ok: true,
    costUsd: tokenCost(model, fields.inputTokens, fields.outputTokens),
  };
}

function makeError(
  llm: LlmName,
  model: string,
  start: number,
  err: unknown,
): LlmResponse {
  return {
    llm,
    model,
    content: "",
    inputTokens: 0,
    outputTokens: 0,
    elapsed: (performance.now() - start) / 1000,
    error: err instanceof Error ? err.message : String(err),
    ok: false,
    costUsd: 0,
  };
}

/** Render a response as Markdown for combined/groupthink files. */
export function responseToMarkdown(r: LlmResponse): string {
  const header = `## ${r.llm.toUpperCase()} (${r.model})`;
  if (!r.ok) return `${header}\n\n**ERROR:** ${r.error}\n`;
  return `${header}\n\n${r.content}\n`;
}

// ── Base ─────────────────────────────────────────────────────────────────────

export interface BaseLLM {
  readonly name: LlmName;
  readonly model: string;
  query(prompt: string, system?: string): Promise<LlmResponse>;
}

export interface LlmOptions {
  model?: string;
  thinkingBudget?: number;
}

// ── Claude ──────────────────────────────────────────────────────────────────

export class ClaudeLLM implements BaseLLM {
  readonly name = "claude" as const;
  readonly model: string;
  private client: ClaudeClient;
  private thinkingBudget: number;

  constructor(client: ClaudeClient, opts: LlmOptions = {}) {
    this.client = client;
    this.model = opts.model ?? defaultModel("claude");
    this.thinkingBudget = opts.thinkingBudget ?? 0;
  }

  async query(prompt: string, system = ""): Promise<LlmResponse> {
    const start = performance.now();
    try {
      const thinking = this.thinkingBudget > 0;
      const maxTok = thinking ? Math.max(maxTokens(), this.thinkingBudget + 4096) : maxTokens();
      const params: Record<string, unknown> = {
        model: this.model,
        max_tokens: maxTok,
        messages: [{ role: "user", content: prompt }],
      };
      if (system) params.system = system;
      if (thinking) {
        params.thinking = {
          type: "enabled",
          budget_tokens: this.thinkingBudget,
        };
        params.temperature = 1; // required when extended thinking is on
      }

      const msg = await this.client.messages.create(params);
      const text = msg.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text as string)
        .join("\n\n");
      return makeResponse(this.name, this.model, start, {
        content: text,
        inputTokens: msg.usage.input_tokens,
        outputTokens: msg.usage.output_tokens,
      });
    } catch (err) {
      return makeError(this.name, this.model, start, err);
    }
  }
}

// ── GPT ─────────────────────────────────────────────────────────────────────

export class GptLLM implements BaseLLM {
  readonly name = "gpt" as const;
  readonly model: string;
  private client: OpenAiClient;

  constructor(client: OpenAiClient, opts: LlmOptions = {}) {
    this.client = client;
    this.model = opts.model ?? defaultModel("gpt");
  }

  async query(prompt: string, system = ""): Promise<LlmResponse> {
    const start = performance.now();
    try {
      const sysRole = GPT_DEVELOPER_ROLE_MODELS.has(this.model) ? "developer" : "system";
      const messages: Array<{ role: string; content: string }> = [];
      if (system) messages.push({ role: sysRole, content: system });
      messages.push({ role: "user", content: prompt });

      const params: Record<string, unknown> = { model: this.model, messages };
      if (GPT_COMPLETION_TOKEN_MODELS.has(this.model)) {
        // Budget must cover hidden reasoning tokens on top of the desired answer.
        params.max_completion_tokens = Math.max(
          maxTokens() + GPT_REASONING_HEADROOM,
          GPT_REASONING_MIN_COMPLETION_TOKENS,
        );
      } else {
        params.max_tokens = maxTokens();
        params.temperature = temperature();
      }

      const resp = await this.client.chat.completions.create(params);
      const choice = resp.choices[0];
      const text = choice?.message?.content ?? "";
      if (!text) {
        const refusal = choice?.message?.refusal;
        const reason = choice?.finish_reason ?? "unknown";
        if (refusal) throw new Error(`Refusal: ${refusal}`);
        if (reason === "length") {
          throw new Error(
            "Empty response (finish_reason=length): the token budget was consumed " +
              "before any answer. Raise MAX_TOKENS or use a smaller/non-reasoning model.",
          );
        }
        if (reason !== "stop") {
          throw new Error(`Empty response (finish_reason=${reason})`);
        }
      }
      return makeResponse(this.name, this.model, start, {
        content: text,
        inputTokens: resp.usage?.prompt_tokens ?? 0,
        outputTokens: resp.usage?.completion_tokens ?? 0,
      });
    } catch (err) {
      return makeError(this.name, this.model, start, err);
    }
  }
}

// ── Gemini ──────────────────────────────────────────────────────────────────

export class GeminiLLM implements BaseLLM {
  readonly name = "gemini" as const;
  readonly model: string;
  private client: GeminiClient;
  private thinkingBudget: number;

  constructor(client: GeminiClient, opts: LlmOptions = {}) {
    this.client = client;
    this.model = opts.model ?? defaultModel("gemini");
    this.thinkingBudget = opts.thinkingBudget ?? 0;
  }

  async query(prompt: string, system = ""): Promise<LlmResponse> {
    const start = performance.now();
    const contents = system ? `${system}\n\n${prompt}` : prompt;
    try {
      const params: Record<string, unknown> = { model: this.model, contents };
      if (this.thinkingBudget > 0) {
        params.config = {
          thinkingConfig: { thinkingBudget: this.thinkingBudget },
        };
      }
      const resp = await this.client.models.generateContent(params);
      return makeResponse(this.name, this.model, start, {
        content: resp.text ?? "",
        inputTokens: resp.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: resp.usageMetadata?.candidatesTokenCount ?? 0,
      });
    } catch (err) {
      return makeError(this.name, this.model, start, err);
    }
  }
}

// ── DeepSeek (OpenAI-compatible) ──────────────────────────────────────────────

export class DeepSeekLLM implements BaseLLM {
  readonly name = "deepseek" as const;
  readonly model: string;
  private client: OpenAiClient;

  constructor(client: OpenAiClient, opts: LlmOptions = {}) {
    this.client = client;
    this.model = opts.model ?? defaultModel("deepseek");
  }

  async query(prompt: string, system = ""): Promise<LlmResponse> {
    const start = performance.now();
    try {
      const messages: Array<{ role: string; content: string }> = [];
      if (system) messages.push({ role: "system", content: system });
      messages.push({ role: "user", content: prompt });

      const resp = await this.client.chat.completions.create({
        model: this.model,
        max_tokens: maxTokens(),
        temperature: temperature(),
        messages,
      });
      return makeResponse(this.name, this.model, start, {
        content: resp.choices[0]?.message?.content ?? "",
        inputTokens: resp.usage?.prompt_tokens ?? 0,
        outputTokens: resp.usage?.completion_tokens ?? 0,
      });
    } catch (err) {
      return makeError(this.name, this.model, start, err);
    }
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export interface BuildLlmsOptions {
  names?: LlmName[];
  models?: Partial<Record<LlmName, string>>;
  extras?: Partial<Record<LlmName, LlmOptions>>;
  /** Injected provider clients (used by tests; production fills these lazily). */
  clients: Partial<Record<LlmName, unknown>>;
}

/** Instantiate LLM wrappers from injected clients. */
export function buildLlms(opts: BuildLlmsOptions): Record<string, BaseLLM> {
  const names = opts.names ?? (Object.keys(opts.clients) as LlmName[]);
  const result: Record<string, BaseLLM> = {};
  for (const name of names) {
    const client = opts.clients[name];
    if (client === undefined) {
      throw new Error(`No client provided for LLM '${name}'.`);
    }
    const llmOpts: LlmOptions = {
      model: opts.models?.[name],
      ...opts.extras?.[name],
    };
    switch (name) {
      case "claude":
        result[name] = new ClaudeLLM(client as ClaudeClient, llmOpts);
        break;
      case "gpt":
        result[name] = new GptLLM(client as OpenAiClient, llmOpts);
        break;
      case "gemini":
        result[name] = new GeminiLLM(client as GeminiClient, llmOpts);
        break;
      case "deepseek":
        result[name] = new DeepSeekLLM(client as OpenAiClient, llmOpts);
        break;
      default:
        throw new Error(`Unknown LLM: '${name}'.`);
    }
  }
  return result;
}

// Real provider SDK wiring lives in providerClients.ts. Keeping the npm: imports
// out of this module's graph is what lets the test suite run fully offline.

// ── Router ────────────────────────────────────────────────────────────────────

export class LLMRouter {
  private llms: Record<string, BaseLLM>;

  constructor(llms: Record<string, BaseLLM>) {
    this.llms = llms;
  }

  get activeLlms(): string[] {
    return Object.keys(this.llms);
  }

  /** Look up a single LLM wrapper by name (undefined if not active). */
  getLlm(name: string): BaseLLM | undefined {
    return this.llms[name];
  }

  /** Fan out one prompt to many LLMs concurrently. Each response captures its own errors. */
  async queryAll(
    prompt: string,
    system = "",
    llmNames?: string[],
  ): Promise<LlmResponse[]> {
    const targets = (llmNames ?? this.activeLlms).filter((n) => n in this.llms);
    return await Promise.all(
      targets.map((n) => this.llms[n].query(prompt, system)),
    );
  }

  async queryOne(
    llmName: string,
    prompt: string,
    system = "",
  ): Promise<LlmResponse> {
    const llm = this.llms[llmName];
    if (!llm) {
      throw new Error(
        `LLM '${llmName}' not in router. Active: ${this.activeLlms.join(", ")}`,
      );
    }
    return await llm.query(prompt, system);
  }
}
