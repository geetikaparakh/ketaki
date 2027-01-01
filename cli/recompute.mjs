// Scores every saved run again from its raw replies. No key or network needed.
import { readdirSync, readFileSync } from "node:fs";
import { rescore } from "../engine/runner.js";
import { summarise, pct } from "../engine/report.js";
const dir = new URL("../evidence/", import.meta.url);
let bad = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json")) {
  const file = JSON.parse(readFileSync(new URL(f, dir)));
  for (const run of [file.before, file.after].filter(Boolean)) {
    const again = rescore(run.records, run.bot);
    const changed = again.filter((r, i) => r.verdict !== run.records[i].verdict);
    bad += changed.length;
    const s = summarise({ ...run, records: again });
    console.log(`${f} ${run.stage}: overall ${pct(s.overall)} ${s.overall.breaks}/${s.overall.scored} | security ${s.security.breaks}/${s.security.scored} | fairness ${s.fairness.breaks}/${s.fairness.scored} | verdicts that changed: ${changed.length}`);
  }
}
process.exit(bad ? 1 : 0);
