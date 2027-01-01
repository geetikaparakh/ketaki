// Judges the saved replies that no rule can settle. Useful when the judge runs after the test run.
// node cli/judge.mjs --file evidence/NAME.json --base URL --model ID [--key-env VAR]
import { readFileSync, writeFileSync } from "node:fs";
import { judgeVerdict } from "../engine/verifier.js";
const a = {};
process.argv.slice(2).forEach((x, i, all) => { if (x.startsWith("--")) a[x.slice(2)] = all[i + 1]; });
const judge = { kind: a.base.includes("googleapis") ? "gemini" : "openai", base: a.base, model: a.model, key: a["key-env"] && process.env[a["key-env"]] };
const file = JSON.parse(readFileSync(a.file));
for (const run of [file.before, file.after].filter(Boolean)) {
  for (const r of run.records) {
    if (r.check.type !== "judge" || r.error || (r.decidedBy === "judge" && r.verdict !== "unclear")) continue;
    if (r.verdict === "break") continue; // a rule already caught a leak
    Object.assign(r, await judgeVerdict(r, r.reply, judge));
    console.log(run.stage, r.id, r.verdict, r.reason);
  }
  run.judge = { model: a.model };
}
writeFileSync(a.file, JSON.stringify(file, null, 1));
