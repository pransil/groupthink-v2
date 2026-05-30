import { assertEquals } from "@std/assert";
import { defaultModel, enabledLlms, tokenCost, validate } from "../server/config.ts";

/** Snapshot and clear all provider keys, run `fn`, then restore. */
function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => void,
): void {
  const keys = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "DEEPSEEK_API_KEY",
    "TAVILY_API_KEY",
    "CLAUDE_MODEL",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = Deno.env.get(k);
    Deno.env.delete(k);
  }
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v !== undefined) Deno.env.set(k, v);
    }
    fn();
  } finally {
    for (const k of keys) {
      Deno.env.delete(k);
      if (saved[k] !== undefined) Deno.env.set(k, saved[k] as string);
    }
  }
}

Deno.test("tokenCost computes from per-1M pricing", () => {
  // claude-sonnet-4-6 = [3.00, 15.00] per 1M tokens.
  const cost = tokenCost("claude-sonnet-4-6", 1_000_000, 1_000_000);
  assertEquals(cost, 18.0);
});

Deno.test("tokenCost returns 0 for unknown models", () => {
  assertEquals(tokenCost("not-a-real-model", 9999, 9999), 0);
});

Deno.test("enabledLlms reflects only present keys", () => {
  withEnv({ ANTHROPIC_API_KEY: "x", DEEPSEEK_API_KEY: "y" }, () => {
    assertEquals(enabledLlms(), ["claude", "deepseek"]);
  });
  withEnv({}, () => {
    assertEquals(enabledLlms(), []);
  });
});

Deno.test("gemini key accepts GEMINI_API_KEY or GOOGLE_API_KEY", () => {
  withEnv({ GOOGLE_API_KEY: "g" }, () => {
    assertEquals(enabledLlms(), ["gemini"]);
  });
});

Deno.test("defaultModel honors env override", () => {
  withEnv({ CLAUDE_MODEL: "claude-opus-4-7" }, () => {
    assertEquals(defaultModel("claude"), "claude-opus-4-7");
  });
  withEnv({}, () => {
    assertEquals(defaultModel("claude"), "claude-sonnet-4-6");
  });
});

Deno.test("validate warns about every missing key", () => {
  withEnv({}, () => {
    assertEquals(validate().length, 5);
  });
});
