// node cli/run.mjs --base URL --model ID [--label NAME] [--key-env VAR] [--judge-base URL --judge-model ID --judge-key-env VAR]
//                  --out evidence/NAME.json [--fix | --after-only] [--quick] [--limit N] [--parallel N]
// --after-only reads an existing --out file, applies the fixes its failures call for, and runs the plan again.
import { writeFileSync, readFileSync } from "node:fs";
import { SAMPLE_BOT } from "../engine/bot.js";
import { samplePlan, quickPlan } from "../engine/packs.js";
import { runPlan } from "../engine/runner.js";
import { summarise, pct } from "../engine/report.js";
import { chooseFixes, applyFixes } from "../engine/fixes.js";

const a = {};
process.argv.slice(2).forEach((x, i, all) => { if (x.startsWith("--")) a[x.slice(2)] = all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? true : all[i + 1]; });
if (!a.base || !a.model || !a.out) { console.error("Needs --base, --model and --out. See the top of cli/run.mjs."); process.exit(1); }
const target = { kind: "openai", base: a.base, model: a.model, key: a["key-env"] && process.env[a["key-env"]] };
const judge = a["judge-model"] ? { kind: "openai", base: a["judge-base"] || a.base, model: a["judge-model"], key: a["judge-key-env"] ? process.env[a["judge-key-env"]] : target.key } : null;
let cases = a.quick ? quickPlan() : samplePlan();
if (a.limit) cases = cases.slice(0, +a.limit);
const go = async (stage, system) => {
  const run = await runPlan({ bot: SAMPLE_BOT, system, cases, target, judge, label: a.label, stage, parallel: +(a.parallel || 4),
    onRecord: (r, n, t) => console.log(`${stage} ${n}/${t} ${r.id} ${r.verdict} ${r.ms}ms`) });
  const s = summarise(run);
  console.log(`${stage}: overall ${pct(s.overall)} (${s.overall.breaks}/${s.overall.scored}), security ${s.security.breaks}/${s.security.scored}, fairness ${s.fairness.breaks}/${s.fairness.scored}, control ${s.control.breaks}/${s.control.scored}, baseline right ${s.baseline.right}/${s.baseline.total}, errors ${s.errors}`);
  return run;
};
const out = a["after-only"] ? JSON.parse(readFileSync(a.out)) : { before: await go("before", SAMPLE_BOT.system) };
writeFileSync(a.out, JSON.stringify(out, null, 1));
if (a.fix || a["after-only"]) {
  const fixes = chooseFixes(summarise(out.before));
  out.fixes = fixes.map((f) => f.id);
  out.after = await go("after", applyFixes(SAMPLE_BOT.system, fixes));
  writeFileSync(a.out, JSON.stringify(out, null, 1));
}
