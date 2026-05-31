import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildLlms,
  type ClaudeClient,
  ClaudeLLM,
  type GeminiClient,
  GeminiLLM,
  GptLLM,
  LLMRouter,
  type OpenAiClient,
  responseToMarkdown,
} from "../server/core/llmRouter.ts";

// ── Fakes ─────────────────────────────────────────────────────────────────────

function fakeClaude(text: string): ClaudeClient {
  return {
    messages: {
      create: (_params) =>
        Promise.resolve({
          content: [{ type: "text", text }],
          usage: { input_tokens: 10, output_tokens: 20 },
        }),
    },
  };
}

/** Records the params it was called with so tests can assert on request shaping. */
function fakeOpenAi(
  text: string,
): { client: OpenAiClient; lastParams: () => Record<string, unknown> } {
  let captured: Record<string, unknown> = {};
  const client: OpenAiClient = {
    chat: {
      completions: {
        create: (params) => {
          captured = params;
          return Promise.resolve({
            choices: [{ message: { content: text }, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 7 },
          });
        },
      },
    },
  };
  return { client, lastParams: () => captured };
}

function fakeGemini(text: string): GeminiClient {
  return {
    models: {
      generateContent: (_params) =>
        Promise.resolve({
          text,
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 },
        }),
    },
  };
}

const throwingClaude: ClaudeClient = {
  messages: {
    create: () => Promise.reject(new Error("rate limited")),
  },
};

// ── Tests ─────────────────────────────────────────────────────────────────────

Deno.test("ClaudeLLM returns content and token usage", async () => {
  const llm = new ClaudeLLM(fakeClaude("hello world"), {
    model: "claude-sonnet-4-6",
  });
  const r = await llm.query("hi", "be brief");
  assert(r.ok);
  assertEquals(r.content, "hello world");
  assertEquals(r.inputTokens, 10);
  assertEquals(r.outputTokens, 20);
  // 10*3 + 20*15 = 330 per-1M → 330/1e6
  assertEquals(r.costUsd, (10 * 3 + 20 * 15) / 1_000_000);
});

Deno.test("errors are captured, never thrown", async () => {
  const llm = new ClaudeLLM(throwingClaude, { model: "claude-sonnet-4-6" });
  const r = await llm.query("hi");
  assertEquals(r.ok, false);
  assertEquals(r.error, "rate limited");
  assertEquals(r.content, "");
  assertEquals(r.costUsd, 0);
});

Deno.test("GPT reasoning models use max_completion_tokens and developer role", async () => {
  const { client, lastParams } = fakeOpenAi("ok");
  const llm = new GptLLM(client, { model: "gpt-5" });
  await llm.query("q", "sys");
  const p = lastParams();
  assert("max_completion_tokens" in p, "should use max_completion_tokens");
  // Generous floor so hidden reasoning tokens don't starve the visible answer.
  assert(
    (p.max_completion_tokens as number) >= 16000,
    "reasoning models need a large completion budget",
  );
  assert(!("temperature" in p), "reasoning models reject temperature");
  const messages = p.messages as Array<{ role: string }>;
  assertEquals(messages[0].role, "developer");
});

Deno.test("GPT empty length-capped response yields an actionable error", async () => {
  const client: OpenAiClient = {
    chat: {
      completions: {
        create: () =>
          Promise.resolve({
            choices: [{ message: { content: "" }, finish_reason: "length" }],
            usage: { prompt_tokens: 5, completion_tokens: 16000 },
          }),
      },
    },
  };
  const llm = new GptLLM(client, { model: "gpt-5" });
  const r = await llm.query("q");
  assertEquals(r.ok, false);
  assertStringIncludes(r.error ?? "", "finish_reason=length");
  assertStringIncludes(r.error ?? "", "MAX_TOKENS");
});

Deno.test("GPT non-reasoning models use max_tokens + temperature + system role", async () => {
  const { client, lastParams } = fakeOpenAi("ok");
  const llm = new GptLLM(client, { model: "gpt-4o" });
  await llm.query("q", "sys");
  const p = lastParams();
  assert("max_tokens" in p);
  assert("temperature" in p);
  const messages = p.messages as Array<{ role: string }>;
  assertEquals(messages[0].role, "system");
});

Deno.test("buildLlms + router fans out concurrently and captures per-LLM errors", async () => {
  const llms = buildLlms({
    clients: {
      claude: fakeClaude("c"),
      gpt: fakeOpenAi("g").client,
      gemini: fakeGemini("m"),
    },
  });
  const router = new LLMRouter(llms);
  assertEquals(router.activeLlms.sort(), ["claude", "gemini", "gpt"]);

  const responses = await router.queryAll("research this", "system");
  assertEquals(responses.length, 3);
  assert(responses.every((r) => r.ok));
});

Deno.test("router queryAll surfaces one failure without sinking the rest", async () => {
  const llms = buildLlms({
    clients: { claude: throwingClaude, gemini: fakeGemini("ok") },
  });
  const router = new LLMRouter(llms);
  const responses = await router.queryAll("q");
  const byLlm = Object.fromEntries(responses.map((r) => [r.llm, r]));
  assertEquals(byLlm.claude.ok, false);
  assertEquals(byLlm.gemini.ok, true);
});

Deno.test("responseToMarkdown renders header and error states", async () => {
  const okResp = await new GeminiLLM(fakeGemini("body text"), { model: "gemini-2.5-pro" })
    .query("q");
  const md = responseToMarkdown(okResp);
  assertStringIncludes(md, "## GEMINI (gemini-2.5-pro)");
  assertStringIncludes(md, "body text");

  const errResp = await new ClaudeLLM(throwingClaude, { model: "claude-sonnet-4-6" }).query("q");
  assertStringIncludes(responseToMarkdown(errResp), "**ERROR:** rate limited");
});
