import type { LlmName } from "../types.ts";

function fmt(usd: number): string {
  return usd < 0.01 && usd > 0 ? `<$0.01` : `$${usd.toFixed(2)}`;
}

export function CostWidget(
  { total, byLlm }: { total: number; byLlm: Partial<Record<LlmName, number>> },
) {
  const entries = Object.entries(byLlm) as [LlmName, number][];
  return (
    <div className="cost-widget" title="Estimated cost (not billing)">
      <span className="cost-total">{fmt(total)}</span>
      {entries.length > 0 && (
        <span className="cost-breakdown">
          {entries.map(([llm, cost]) => (
            <span key={llm} className={`chip llm-${llm}`}>{llm} {fmt(cost)}</span>
          ))}
        </span>
      )}
    </div>
  );
}
