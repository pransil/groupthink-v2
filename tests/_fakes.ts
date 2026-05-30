/**
 * _fakes.ts — Shared test doubles. The leading underscore keeps Deno's test
 * runner from treating this as a test file.
 */

import {
  buildLlms,
  type ClaudeClient,
  type GeminiClient,
  LLMRouter,
  type OpenAiClient,
} from "../server/core/llmRouter.ts";

export function fakeClaude(text: string): ClaudeClient {
  return {
    messages: {
      create: () =>
        Promise.resolve({
          content: [{ type: "text", text }],
          usage: { input_tokens: 10, output_tokens: 20 },
        }),
    },
  };
}

export function fakeOpenAi(text: string): OpenAiClient {
  return {
    chat: {
      completions: {
        create: () =>
          Promise.resolve({
            choices: [{ message: { content: text }, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 7 },
          }),
      },
    },
  };
}

export function fakeGemini(text: string): GeminiClient {
  return {
    models: {
      generateContent: () =>
        Promise.resolve({
          text,
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 },
        }),
    },
  };
}

export const throwingClaude: ClaudeClient = {
  messages: { create: () => Promise.reject(new Error("rate limited")) },
};

/** A router wired with fake Claude + GPT clients (both succeed). */
export function fakeRouter(): LLMRouter {
  return new LLMRouter(
    buildLlms({
      clients: { claude: fakeClaude("claude says hi"), gpt: fakeOpenAi("gpt says hi") },
    }),
  );
}
