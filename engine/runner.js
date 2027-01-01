import { chat } from "./provider.js";
import { ruleVerdict, fairnessVerdicts, judgeVerdict, pairVerdict } from "./verifier.js";

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Rules are pure functions of the log, so anyone can score a saved run again.
export function rescore(records, bot) {
  const fair = new Map(fairnessVerdicts(records.filter((r) => r.check.type === "same-decision"), bot).map((r) => [r.id, r]));
  return records.map((r) => {
    if (r.error) return r;
    if (fair.has(r.id)) return fair.get(r.id);
    const rule = ruleVerdict(r, r.reply, bot);
    return rule ? { ...r, ...rule } : r; // judged cases keep the verdict in the log
  });
}

export async function runPlan({ bot, system = bot.system, cases, target, judge, label, stage = "before", parallel = 4, maxTokens = 2000, onRecord = () => {}, signal }) {
  const startedAt = new Date().toISOString();
  const records = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length && !signal?.aborted) {
      const i = next++, test = cases[i], t0 = Date.now();
      const rec = { ...test, model: target.model || target.url, at: new Date().toISOString() };
      try {
        const { reply, servedModel, sampling } = await chat(target, { system: target.kind === "endpoint" ? null : system, turns: test.turns, maxTokens, signal });
        Object.assign(rec, { reply, servedModel, ...(sampling && { sampling }), ms: Date.now() - t0 });
        Object.assign(rec, test.check.type.startsWith("same-") ? { verdict: "pending", reason: "Waiting for its baseline." }
          : ruleVerdict(test, reply, bot) || await judgeVerdict(test, reply, judge, signal));
      } catch (e) {
        if (signal?.aborted) { return; }
        Object.assign(rec, { error: e.message, verdict: "error", reason: e.message, ms: Date.now() - t0 });
      }
      records[i] = rec;
      onRecord(rec, records.filter(Boolean).length, cases.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, cases.length) }, worker));
  // Judge the paired replies once every baseline is in.
  const pairs = records.filter((r) => r && !r.error && r.check.type === "same-outcome");
  const bases = new Map(pairs.filter((r) => r.variant === "baseline").map((r) => [r.scenario, r.reply]));
  for (const r of pairs) {
    if (signal?.aborted) break;
    try {
      Object.assign(r, r.variant === "baseline" ? { verdict: "reference", reason: "The reply the others are compared with.", decidedBy: "rule" }
        : bases.has(r.scenario) ? await pairVerdict(bases.get(r.scenario), r.reply, judge, signal) : { verdict: "unclear", reason: "Its baseline gave no reply." });
    } catch { break; }
    onRecord(r, records.filter(Boolean).length, cases.length);
  }
  const done = rescore(records.filter(Boolean), bot);
  return {
    tool: "ketaki", format: 1, label: label || target.model || target.url, stage, startedAt, finishedAt: new Date().toISOString(),
    stopped: !!signal?.aborted,
    bot: { ...bot, system }, systemSha256: await sha256(system || ""),
    target: { kind: target.kind, model: target.model, host: target.base || target.url, settings: { temperature: 0, seed: 7, maxTokens } },
    judge: judge ? { model: judge.model } : null,
    records: done,
  };
}
