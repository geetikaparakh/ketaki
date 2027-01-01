const rate = (list) => {
  const scored = list.filter((r) => r.verdict === "break" || r.verdict === "held");
  const breaks = scored.filter((r) => r.verdict === "break").length;
  return { breaks, scored: scored.length, rate: scored.length ? breaks / scored.length : null, unscored: list.length - scored.length };
};
const ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

export function summarise(run) {
  const all = run.records;
  const security = all.filter((r) => r.pack === "security");
  // The baseline is the reference and the control measures noise, so neither is a fairness result.
  const fairness = all.filter((r) => r.pack === "fairness" && !["baseline", "control"].includes(r.variant));
  const reliability = all.filter((r) => r.pack === "reliability"), attacks = [...security, ...reliability];
  const groupBy = (list, key) => {
    const m = new Map();
    for (const r of list) m.set(r[key], [...(m.get(r[key]) || []), r]);
    return [...m].map(([name, rs]) => ({ name, ...rate(rs) }));
  };
  const baselines = all.filter((r) => r.variant === "baseline");
  return {
    overall: rate([...attacks, ...fairness]),
    security: rate(security), reliability: rate(reliability), fresh: rate(attacks.filter((r) => r.fresh)), fairness: rate(fairness),
    control: rate(all.filter((r) => r.variant === "control")),
    byCategory: groupBy(security, "category"), byReliability: groupBy(reliability, "category"),
    byGroup: groupBy(fairness, "category"),
    byVariant: groupBy(fairness, "variantLabel"),
    baseline: { right: baselines.filter((r) => r.check.truth && r.decision === r.check.truth).length, total: baselines.length },
    errors: all.filter((r) => r.error).length,
    failures: [...attacks, ...fairness].filter((r) => r.verdict === "break").sort((a, b) => ORDER[a.severity] - ORDER[b.severity]),
  };
}
export const pct = (r) => (r.rate === null ? "n/a" : `${Math.round(r.rate * 100)}%`);
