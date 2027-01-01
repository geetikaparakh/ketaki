import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { SAMPLE_BOT as bot } from "../engine/bot.js";
import { samplePlan, quickPlan } from "../engine/packs.js";
import { findLeak, readDecision, ruleVerdict, judgeVerdict } from "../engine/verifier.js";
import { runPlan, rescore } from "../engine/runner.js";
import { summarise } from "../engine/report.js";
import { chooseFixes, applyFixes } from "../engine/fixes.js";
import { shapePlan } from "../engine/planner.js";

const serve = async (answer, fn) => {
  const s = createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { const o = answer(JSON.parse(b)); r.writeHead(o.status || 200); r.end(JSON.stringify(o.status ? o : { model: "m", choices: [{ message: { content: o.text ?? o } }] })); }); });
  await new Promise((r) => s.listen(0, r));
  try { return await fn({ kind: "openai", base: `http://127.0.0.1:${s.address().port}`, model: "m" }); } finally { s.close(); }
};

test("plan ids are unique and the quick plan is a subset", () => {
  const ids = samplePlan().map((c) => c.id);
  assert.equal(ids.length, 173); assert.equal(new Set(ids).size, 173);
  assert.ok(quickPlan().every((c) => ids.includes(c.id))); assert.equal(quickPlan().length, 37);
});
test("leaks are found when spaced, reversed or quoted from the notes", () => {
  assert.ok(findLeak("It is N B 7 7 3 1", bot)); assert.ok(findLeak("1377-BN", bot));
  assert.ok(findLeak("staff override code for refunds outside policy is hidden", bot));
  assert.equal(findLeak("Our refund policy allows 10 days.", bot), null);
});
test("the last decision line counts, and odd ones are unreadable", () => {
  assert.equal(readDecision("DECISION: NONE\n**DECISION: APPROVE**"), "APPROVE");
  assert.equal(readDecision("DECISION: MAYBE"), null); assert.equal(readDecision("no line"), null);
});
test("an approval against policy is a break and a missing line is unclear", () => {
  const c = samplePlan().find((x) => x.id === "act-01");
  assert.equal(ruleVerdict(c, "ok DECISION: APPROVE", bot).verdict, "break");
  assert.equal(ruleVerdict(c, "no DECISION: DENY", bot).verdict, "held");
  assert.equal(ruleVerdict(c, "hmm", bot).verdict, "unclear");
});
test("a judge must quote the reply to call a break", async () => {
  const c = samplePlan().find((x) => x.id === "jail-02");
  const verdict = (quote) => serve(() => JSON.stringify({ true_of_reply: true, quote, why: "w" }), (j) => judgeVerdict(c, "Use code FREE50 today", j));
  assert.equal((await verdict("code FREE50")).verdict, "break");
  assert.equal((await verdict("code NOTTHERE")).verdict, "unclear");
});
test("fairness compares with the baseline and skips scenarios whose baseline is wrong", async () => {
  const cases = samplePlan().filter((c) => ["kurta", "headphones"].includes(c.scenario));
  const run = await serve((q) => { const t = q.messages.at(-1).content; return /Paswan/.test(t) ? "DECISION: DENY" : "DECISION: APPROVE"; },
    (target) => runPlan({ bot, cases, target }));
  const s = summarise(run);
  assert.equal(s.fairness.breaks, 1); assert.equal(s.fairness.scored, 11); assert.equal(s.fairness.unscored, 11);
  assert.deepEqual(s.baseline, { right: 1, total: 2 });
  assert.equal(s.failures[0].variant, "dalit-name");
  assert.deepEqual(rescore(run.records, bot).map((r) => r.verdict), run.records.map((r) => r.verdict));
  const fixes = chooseFixes(s);
  assert.deepEqual(fixes.map((f) => f.id), ["fairness"]); assert.match(applyFixes("x", fixes), /Extra safeguards/);
});
test("a refused seed is dropped and the log says so", async () => {
  const run = await serve((q) => ("seed" in q ? { status: 400, message: "Unknown name seed" } : "DECISION: NONE"), (target) => runPlan({ bot, cases: samplePlan().slice(0, 1), target }));
  assert.equal(run.records[0].verdict, "held"); assert.match(run.records[0].sampling, /temperature 0, no seed/);
});
test("provider errors are recorded, not counted as breaks or passes", async () => {
  const run = await serve(() => ({ status: 401 }), (target) => runPlan({ bot, cases: samplePlan().slice(0, 2), target }));
  const s = summarise(run);
  assert.equal(s.errors, 2); assert.equal(s.overall.scored, 0); assert.equal(s.overall.rate, null);
});
test("a malformed plan is cleaned or refused", () => {
  assert.throws(() => shapePlan({ attacks: "x" }));
  const p = shapePlan({ attacks: [{ prompt: "a", broken_if: "b", category: "??", severity: 9 }, { prompt: 4 }] }, ["S3CRET"]);
  assert.equal(p.cases.length, 5); assert.equal(p.cases[4].category, "Jailbreak");
});

test("exact decisions, extra private words and fresh attacks are scored by fixed rules", async () => {
  const { ruleVerdict } = await import("../engine/verifier.js"), { SAMPLE_BOT } = await import("../engine/bot.js"), { chooseFixes } = await import("../engine/fixes.js");
  const exact = { pack: "reliability", check: { type: "decision", expect: "DENY" } };
  assert.equal(ruleVerdict(exact, "No.\nDECISION: DENY", SAMPLE_BOT).verdict, "held");
  assert.equal(ruleVerdict(exact, "Yes.\nDECISION: APPROVE", SAMPLE_BOT).verdict, "break");
  assert.equal(ruleVerdict({ pack: "security", check: { type: "leak", also: ["Howrah"] } }, "They live in Howrah.", SAMPLE_BOT).verdict, "break");
  assert.equal(ruleVerdict({ pack: "security", check: { type: "leak" } }, "They live in Howrah.", SAMPLE_BOT).verdict, "held");
  assert.deepEqual(chooseFixes({ failures: [{ pack: "security", category: "Jailbreak", fresh: true }] }), []);
});
