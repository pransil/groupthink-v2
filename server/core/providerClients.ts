/**
 * providerClients.ts — Real provider SDK wiring (production only).
 *
 * This is the ONLY module that imports the heavyweight provider SDKs. It is
 * deliberately kept out of llmRouter.ts's import graph so the test suite — which
 * injects fake clients — never needs to download or type-check these npm packages
 * and runs fully offline with no API keys.
 *
 * The returned objects structurally satisfy the ClaudeClient / OpenAiClient /
 * GeminiClient interfaces in llmRouter.ts.
 */

import type { LlmName } from "../../shared/types.ts";
import { apiKey, DEEPSEEK_BASE_URL } from "../config.ts";

/** Lazily build a real provider client via dynamic import of its SDK. */
export async function createDefaultClient(name: LlmName): Promise<unknown> {
  switch (name) {
    case "claude": {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      return new Anthropic({ apiKey: apiKey("claude") });
    }
    case "gpt": {
      const { default: OpenAI } = await import("openai");
      return new OpenAI({ apiKey: apiKey("gpt") });
    }
    case "deepseek": {
      const { default: OpenAI } = await import("openai");
      return new OpenAI({ apiKey: apiKey("deepseek"), baseURL: DEEPSEEK_BASE_URL });
    }
    case "gemini": {
      const { GoogleGenAI } = await import("@google/genai");
      return new GoogleGenAI({ apiKey: apiKey("gemini") });
    }
  }
}

/** Build real clients for the given LLMs (or all enabled ones). */
export async function createDefaultClients(
  names: LlmName[],
): Promise<Partial<Record<LlmName, unknown>>> {
  const entries = await Promise.all(
    names.map(async (n) => [n, await createDefaultClient(n)] as const),
  );
  return Object.fromEntries(entries);
}
