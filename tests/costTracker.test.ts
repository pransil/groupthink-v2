import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";
import { CostTracker } from "../server/core/costTracker.ts";
import type { LlmResponse } from "../shared/types.ts";

function resp(over: Partial<LlmResponse> = {}): LlmResponse {
  return {
    llm: "claude",
    model: "claude-sonnet-4-6",
    content: "x",
    elapsed: 0.1,
    error: null,
    inputTokens: 100,
    outputTokens: 200,
    ok: true,
    costUsd: 0.0033,
    ...over,
  };
}

Deno.test("addResponses skips failed responses", () => {
  const ct = new CostTracker("/tmp/unused");
  ct.addResponses(
    [
      resp(),
      resp({ ok: false, error: "boom", costUsd: 0 }),
    ],
    1,
    "initial",
  );
  assertEquals(ct.records.length, 1);
});

Deno.test("aggregations sum across records", () => {
  const ct = new CostTracker("/tmp/unused");
  ct.addResponse(resp({ llm: "claude", costUsd: 0.01 }), 1, "initial");
  ct.addResponse(resp({ llm: "gpt", costUsd: 0.02 }), 1, "initial");
  ct.addResponse(resp({ llm: "claude", costUsd: 0.03 }), 1, "groupthink");

  assertAlmostEquals(ct.totalCost(), 0.06);
  assertAlmostEquals(ct.costByLlm().claude ?? 0, 0.04);
  assertAlmostEquals(ct.costByLlm().gpt ?? 0, 0.02);
  const tokens = ct.totalTokens();
  assertEquals(tokens.input, 300);
  assertEquals(tokens.output, 600);
});

Deno.test("save and load round-trip via costs.json", async () => {
  const base = await Deno.makeTempDir({ prefix: "gt_cost_" });
  try {
    const ct = new CostTracker(base);
    ct.addResponse(resp({ costUsd: 0.05 }), 1, "initial");
    await ct.save();
    assert(existsSync(`${base}/costs.json`));

    const loaded = CostTracker.load(base);
    assertEquals(loaded.records.length, 1);
    assertAlmostEquals(loaded.totalCost(), 0.05);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

Deno.test("load tolerates a corrupt costs.json", async () => {
  const base = await Deno.makeTempDir({ prefix: "gt_cost_bad_" });
  try {
    await Deno.writeTextFile(`${base}/costs.json`, "{ not valid json");
    const loaded = CostTracker.load(base);
    assertEquals(loaded.records.length, 0);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});
