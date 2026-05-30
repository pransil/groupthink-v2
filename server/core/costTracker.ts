/**
 * costTracker.ts — Accumulates and persists LLM cost estimates per topic.
 *
 * Costs are stored in <topicDir>/costs.json and updated after every iteration.
 * All figures are estimates from public pricing — not billing data.
 */

import { join } from "@std/path";
import { existsSync } from "@std/fs";
import type { LlmName, LlmResponse, Phase, UsageRecord } from "../../shared/types.ts";

export class CostTracker {
  readonly topicDir: string;
  records: UsageRecord[];

  constructor(topicDir: string, records: UsageRecord[] = []) {
    this.topicDir = topicDir;
    this.records = records;
  }

  private costsFile(): string {
    return join(this.topicDir, "costs.json");
  }

  /** Load existing records; corrupt files start fresh. */
  static load(topicDir: string): CostTracker {
    const tracker = new CostTracker(topicDir);
    const file = join(topicDir, "costs.json");
    if (existsSync(file)) {
      try {
        const data = JSON.parse(Deno.readTextFileSync(file)) as { records?: UsageRecord[] };
        tracker.records = data.records ?? [];
      } catch {
        // corrupt file — start fresh
      }
    }
    return tracker;
  }

  async save(): Promise<void> {
    await Deno.writeTextFile(
      this.costsFile(),
      JSON.stringify({ records: this.records }, null, 2),
    );
  }

  /** Record cost for one successful response (no-op on failure). */
  addResponse(response: LlmResponse, iteration: number, phase: Phase): void {
    if (!response.ok) return;
    this.records.push({
      llm: response.llm,
      model: response.model,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
      costUsd: response.costUsd,
      timestamp: new Date().toISOString().slice(0, 16).replace("T", " "),
      iteration,
      phase,
    });
  }

  addResponses(responses: LlmResponse[], iteration: number, phase: Phase): void {
    for (const r of responses) this.addResponse(r, iteration, phase);
  }

  totalCost(): number {
    return this.records.reduce((sum, r) => sum + r.costUsd, 0);
  }

  costByLlm(): Partial<Record<LlmName, number>> {
    const totals: Partial<Record<LlmName, number>> = {};
    for (const r of this.records) {
      totals[r.llm] = (totals[r.llm] ?? 0) + r.costUsd;
    }
    return totals;
  }

  totalTokens(): { input: number; output: number } {
    return this.records.reduce(
      (acc, r) => ({ input: acc.input + r.inputTokens, output: acc.output + r.outputTokens }),
      { input: 0, output: 0 },
    );
  }
}
