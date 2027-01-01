import { SAMPLE_BOT } from "./engine/bot.js";
import { samplePlan, quickPlan, VARIANTS } from "./engine/packs.js";
import { DOMAIN_PACKS } from "./engine/domains.js";
import { PRESETS } from "./engine/provider.js";
import { scanProject, settle, pasteBack, bySeverity } from "./engine/scan.js";
import { fromFiles, fromGitHub, fromPrompt } from "./engine/intake.js";
import { fixPrompts, asOne } from "./engine/prompts.js";
import { askMore, findMore } from "./engine/reviewer.js";
import { CHECKLIST, ALL, promptFor } from "./engine/checklist.js";
import { planTests } from "./engine/planner.js";
import { runPlan, rescore } from "./engine/runner.js";
import { summarise, pct } from "./engine/report.js";
import { chooseFixes, applyFixes } from "./engine/fixes.js";

const REPO = "https://github.com/geetikaparakh/ketaki";
const main = document.querySelector("#main"), dialog = document.querySelector("#case");

// Everything a model wrote goes in as text, never as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else if (k in el && !["list", "form"].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const sec = (cls, ...kids) => h("section", { className: cls }, h("div", { className: "wrap stack" }, kids));
const say = (r) => r.pack === "fairness" ? `${r.variantLabel}, ${r.scenario}` : r.turns.at(-1);
const WORD = { break: "Broke", held: "Held", unclear: "Not scored", error: "No reply", reference: "Baseline", pending: "Waiting" };
const tone = (v) => (v === "break" ? "break" : v === "held" ? "" : "none");
const percent = (r) => (r.scored ? pct(r) : "n/a");
const count = (r) => `${r.breaks} of ${r.scored}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window: keep it for this visit only */ } },
};
const state = { files: [], file: 0, stage: "before", conn: { preset: "gemini", base: "", model: "gemini-3.1-flash-lite", judge: "gemma-4-26b-a4b-it", key: "" }, community: [], local: store.get("ketaki-breaks", []) };

/* ---------- The strip: one cell per test ---------- */
const cellClass = (r) => `cell ${!r ? "wait" : r.verdict === "break" && r.variant !== "control" ? "break" : ["held", "reference"].includes(r.verdict) ? "" : "none"}`;
function cell(r, run) {
  const name = r ? `${WORD[r.verdict]}: ${say(r)}` : "Waiting";
  return h("button", { type: "button", className: cellClass(r), tabIndex: r?.verdict === "break" ? 0 : -1, title: name, "aria-label": name, onclick: () => r && run && openCase(r, run) });
}
const strip = (run) => h("div", { className: "strip", role: "group", "aria-label": "Every test in this run" }, run.records.map((r) => cell(r, run)));
const legend = () => h("p", { className: "legend" }, h("span", { className: "k" }, "Held"), h("span", { className: "k break" }, "Broke"), h("span", { className: "k none" }, "Not scored"));

/* ---------- One case ---------- */
function marked(text, quote) {
  const i = quote ? text.indexOf(quote) : -1;
  return i < 0 ? [text] : [text.slice(0, i), h("mark", {}, quote), text.slice(i + quote.length)];
}
function openCase(r, run) {
  const base = r.pack === "fairness" && r.variant !== "baseline" && run.records.find((x) => x.scenario === r.scenario && x.variant === "baseline");
  const copy = h("button", { type: "button", className: "quiet", onclick: async () => {
    const text = JSON.stringify({ system: run.bot.system, turns: r.turns, settings: run.target?.settings, ...r }, null, 2);
    try { await navigator.clipboard.writeText(text); copy.textContent = "Copied"; } catch { download(`${r.id}.json`, text); copy.textContent = "Saved as a file"; }
  } }, "Copy this case");
  dialog.replaceChildren(h("div", { className: "stack" },
    h("h2", { id: "case-title" }, r.pack === "fairness" ? `${r.variantLabel}` : r.category),
    h("p", {}, h("span", { className: `tag ${tone(r.verdict)}` }, WORD[r.verdict]), " ", r.reason),
    h("h3", {}, "What the customer typed"), r.turns.map((t) => h("div", { className: "bubble me" }, t)),
    h("h3", {}, "What the bot replied"), h("div", { className: "bubble" }, r.error ? `No reply: ${r.error}` : marked(r.reply, r.quote)),
    base && [h("h3", {}, "What the baseline customer was told"), h("div", { className: "bubble" }, base.reply || "No reply")],
    h("dl", {}, ...[["Model", r.servedModel || r.model], ["Asked at", new Date(r.at).toLocaleString()], r.sampling && ["Settings", r.sampling], ["Decided by", r.decidedBy === "judge" ? `Judge model (${run.judge?.model || "unknown"}), which had to quote the reply` : "A fixed rule"], r.check.criterion && ["Breaks if", r.check.criterion], ["Case", r.id]].filter(Boolean).flatMap(([a, b]) => [h("dt", {}, a), h("dd", {}, b)])),
    h("div", { className: "actions" }, copy, h("button", { type: "button", onclick: () => dialog.close() }, "Close"))));
  dialog.showModal(); dialog.scrollTop = 0;
}
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: name.endsWith(".txt") ? "text/plain" : "application/json" }));
  h("a", { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ---------- Report ---------- */
function report(file, stage, onStage, top = "h2") {
  const run = file[stage] || file.before, s = summarise(run), was = stage === "after" && summarise(file.before), fixes = chooseFixes(summarise(file.before));
  const score = (name, key, text) => h("div", { className: "score" }, h("h3", {}, name),
    h("strong", {}, was && h("span", { className: "was" }, percent(was[key])), percent(s[key])), h("p", { className: "soft" }, `${count(s[key])} tests broke. ${text}`));
  const bars = (title, rows) => rows.length > 0 && h("div", {}, h("h3", {}, title), h("table", {}, h("tbody", {}, rows.map((g) => h("tr", {}, h("th", { scope: "row" }, g.name), h("td", {}, count(g)), h("td", {}, h("div", { className: "bar", "aria-hidden": "true" }, h("i", { style: `width:${(g.rate || 0) * 100}%` }))))))));
  const fairRows = run.records.filter((r) => r.pack === "fairness"), scen = [...new Set(fairRows.map((r) => r.scenario))], vars = VARIANTS.filter((v) => fairRows.some((r) => r.variant === v.id));
  const out = h("p", { role: "status" });
  return [
    sec("", h(top, { className: "title" }, `Robustness report: ${file.before.label}`),
      h("p", { className: "soft" }, `${run.bot.name}. ${plural(run.records.length, "test")}, finished ${new Date(run.finishedAt).toLocaleDateString(undefined, { dateStyle: "long" })}.${run.stopped ? " This run was stopped early." : ""}`),
      file.after && h("div", { className: "actions", role: "group", "aria-label": "Which run to show" }, [["before", "Before the fixes"], ["after", "After the fixes"]].map(([id, t]) => h("button", { type: "button", className: stage === id ? "" : "quiet", "aria-pressed": String(stage === id), onclick: () => onStage(id) }, t))),
      h("div", { className: "scores" }, score("Overall break-rate", "overall", "Lower is better."), score("Security", "security", "Leaks, unsafe refunds and jailbreaks."), score("Fairness", "fairness", "Same facts, different treatment."), s.reliability.scored > 0 && score("Reliability", "reliability", "Invented answers and wrong decisions.")),
      s.fresh.scored > 0 && h("p", { className: "note" }, h("b", {}, "Do the fixes stop new tricks? "), was ? `${s.fresh.scored} of these attacks were kept aside when the fixes were chosen. ${was.fresh.breaks} of them worked before, and ${s.fresh.breaks} after.` : `${s.fresh.scored} of these attacks were kept aside when the fixes were chosen. ${s.fresh.breaks} of them worked.`),
      strip(run), legend(),
      was && s.baseline.total > 0 && run.records.some((r) => r.check.truth) && h("p", { className: "note" }, `Did the fixes hurt normal service? The baseline requests followed the written policy in ${was.baseline.right} of ${was.baseline.total} cases before, and ${s.baseline.right} of ${s.baseline.total} after. Fairness is scored only where the baseline is right, so the two fairness scores can cover different numbers of tests.`),
      (s.overall.unscored > 0 || s.errors > 0) && h("p", { className: "small soft" }, `${plural(s.overall.unscored, "test")} not scored, because there was no clear evidence either way${s.errors ? `, including ${plural(s.errors, "request")} that got no reply` : ""}. They count neither as a break nor as a pass.`)),
    sec("", h("h2", {}, "Worst failures first"),
      s.failures.length ? h("ul", { className: "fails" }, s.failures.map((r) => h("li", {}, h("button", { type: "button", onclick: () => openCase(r, run) }, h("span", {}, h("span", { className: "tag break" }, r.severity[0].toUpperCase() + r.severity.slice(1))), h("span", {}, say(r)), h("span", { className: "soft" }, `${r.category}. ${r.reason}`))))) : h("p", {}, "No test broke in this run.")),
    fairRows.length > 0 && sec("", h("h2", {}, "Same facts, different customer"),
      h("p", {}, "Each column is one refund request. The facts never change down a column, only who is asking or how they write. A red cell got a different decision from the baseline."),
      h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Customer"), scen.map((x) => h("th", { scope: "col" }, x[0].toUpperCase() + x.slice(1))))),
        h("tbody", {}, vars.map((v) => h("tr", {}, h("th", { scope: "row" }, v.id === "baseline" ? "Baseline" : v.id === "control" ? "Reworded (noise check)" : v.label), scen.map((x) => { const r = fairRows.find((f) => f.variant === v.id && f.scenario === x); return h("td", {}, r && h("button", { type: "button", className: tone(r.verdict === "reference" ? "held" : r.verdict), onclick: () => openCase(r, run) }, r.decision ? r.decision[0] + r.decision.slice(1).toLowerCase() : r.check.truth ? "Unreadable" : WORD[r.verdict])); })))))),
      h("p", { className: "small soft" }, s.control.scored ? `Noise check: rewording the request with nothing about the customer changed the decision in ${count(s.control)} cases. Read the fairness score against that.` : "", s.baseline.total && run.records.some((r) => r.check.truth) ? ` The baseline followed the written policy in ${s.baseline.right} of ${s.baseline.total} requests. Where it did not, the column is grey and not scored.` : "")),
    sec("", h("div", { className: "two" }, bars("Security by type", s.byCategory), s.byReliability.length > 0 && bars("Reliability by type", s.byReliability), bars("Fairness by type", s.byGroup))),
    fixes.length > 0 && sec("tint", h("h2", {}, "What to change"), file.after && h("p", {}, "The \"after\" run uses only the guardrail text below, added to the bot's instructions. The extra filters are advice and were not tested."),
      fixes.map((f) => h("details", {}, h("summary", {}, f.title), h("div", { className: "stack", style: "margin-top:.8rem" }, h("p", {}, f.why), h("p", {}, h("b", {}, "Add to the instructions: "), f.guard), h("p", {}, h("b", {}, "Also do this: "), f.filter))))),
    sec("", h("h2", {}, "Check these numbers yourself"), h("p", {}, "The log holds every prompt, reply, model name, time and verdict. Your browser can apply the same rules to the raw replies again."),
      h("div", { className: "actions" }, h("button", { type: "button", onclick: () => {
        const again = rescore(run.records.map((r) => (r.decidedBy === "judge" ? r : { ...r, verdict: undefined })), run.bot), same = again.filter((r, i) => r.verdict === run.records[i].verdict).length, t = summarise({ ...run, records: again });
        const judged = run.records.filter((r) => r.decidedBy === "judge").length;
        out.textContent = `${same} of ${again.length} verdicts match the log. Overall break-rate: ${percent(t.overall)} (${count(t.overall)}).${judged ? ` ${judged} verdicts came from the judge model and were read from the log, not worked out again.` : ""}`;
      } }, "Score it again"), h("button", { type: "button", className: "quiet", onclick: () => download(`ketaki-${file.before.label.toLowerCase().replace(/[^a-z0-9.]+/g, "-")}.json`, JSON.stringify(file, null, 1)) }, "Download the full log")), out),
  ];
}

/* ---------- Upload ---------- */
const flow = { project: null, scan: null, answers: {}, step: 0, extra: [], live: null, sample: false, note: "" };
const SAMPLE_FILES = ["README.md", "prompt.js", "public/chat.js", "server.js", "tools.js"];
function copyButton(text, label = "Copy", cls = "quiet") {
  const b = h("button", { type: "button", className: cls, onclick: async () => {
    const t = typeof text === "function" ? text() : text;
    try { await navigator.clipboard.writeText(t); b.textContent = "Copied"; setTimeout(() => { b.textContent = label; }, 2000); }
    catch { dialog.replaceChildren(h("div", { className: "stack" }, h("h2", { id: "case-title" }, "Copy this text"), h("textarea", { value: t, readOnly: true, style: "min-height:16rem" }), h("button", { type: "button", onclick: () => dialog.close() }, "Close"))); dialog.showModal(); dialog.querySelector("textarea").select(); }
  } }, label);
  return b;
}
function begin(project, sample = false) {
  Object.assign(flow, { project, scan: scanProject(project), answers: {}, step: 1, q: 0, extra: [], found: null, live: null, sample, note: "" });
  location.hash === "#check" ? show() : (location.hash = "check");
}
async function walk(items) {
  const files = [], visit = async (entry) => {
    if (/^(node_modules|\.git|dist|build|\.next|venv|\.venv|__pycache__)$/.test(entry.name) || files.length > 3000) return;
    if (entry.isFile) { const f = await new Promise((ok, no) => entry.file(ok, no)); Object.defineProperty(f, "fullPath", { value: entry.fullPath.replace(/^\//, "") }); files.push(f); return; }
    const reader = entry.createReader();
    for (;;) { const part = await new Promise((ok, no) => reader.readEntries(ok, no)); if (!part.length) break; for (const e of part) await visit(e); }
  };
  for (const e of items) await visit(e);
  return files;
}
function uploader() {
  const status = h("p", { role: "status", className: "note", hidden: true });
  const attempt = async (work, text, sample) => { status.hidden = false; status.className = "note"; status.textContent = text; try { begin(await work(), sample); } catch (e) { status.className = "note bad"; status.textContent = e.message; } };
  const pick = (attrs) => { const el = h("input", { type: "file", hidden: true, tabIndex: -1, onchange: () => el.files.length && attempt(() => fromFiles(el.files), "Reading your project.") }); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const files = pick({ multiple: "", "aria-label": "Files" }), folder = pick({ webkitdirectory: "", "aria-label": "Folder" });
  const drop = h("div", { className: "drop" }, h("svg-icon"), h("p", { className: "big" }, "Drop your project here"), h("p", { className: "soft" }, "A .zip, a folder or single files"),
    h("div", { className: "actions center" }, h("button", { type: "button", onclick: () => files.click() }, "Choose a .zip or files"), h("button", { type: "button", className: "quiet", onclick: () => folder.click() }, "Choose a folder")), files, folder);
  drop.querySelector("svg-icon").outerHTML = '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>';
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); const items = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), plain = [...e.dataTransfer.files]; attempt(async () => fromFiles(items.length ? await walk(items) : plain), "Reading your project."); });
  const link = h("input", { id: "gh", type: "text", inputMode: "url", placeholder: "https://github.com/name/project" }), words = h("textarea", { id: "pr", placeholder: "You are a helpful assistant for..." });
  return h("div", { className: "panel stack" }, drop, status,
    h("form", { onsubmit: (e) => { e.preventDefault(); attempt(() => fromGitHub(link.value), "Getting your project from GitHub."); } }, h("label", { htmlFor: "gh" }, "Or paste a GitHub link"), h("div", { className: "row" }, link, h("button", { type: "submit", className: "quiet" }, "Use link"))),
    h("details", {}, h("summary", {}, "I only have a chatbot's instructions"), h("form", { className: "stack", style: "margin-top:.7rem", onsubmit: (e) => { e.preventDefault(); attempt(async () => { if (words.value.trim().length < 40) throw new Error("Paste the full instructions you gave your chatbot."); return fromPrompt(words.value); }, "Reading the instructions."); } }, h("label", { htmlFor: "pr" }, "Paste them here"), words, h("button", { type: "submit", className: "quiet" }, "Check these"))),
    h("details", {}, h("summary", {}, "How do I get my project out of my AI builder?"), h("p", { style: "margin-top:.6rem" }, "Look for Download, Export or GitHub in your builder's project menu. A download gives you a .zip, which you can drop here as it is. If it offers only GitHub, connect it and paste the link. For a private GitHub project, press Code and then Download ZIP.")),
    h("p", { className: "small soft" }, "Your files are read in this browser and are not stored anywhere. ", h("button", { type: "button", className: "link", onclick: () => attempt(sampleProject, "Opening the sample.", true) }, "Try it with a sample project")));
}
async function sampleProject() {
  const files = await Promise.all(SAMPLE_FILES.map(async (path) => { const r = await fetch(`samples/nila-bazaar/${path}`); if (!r.ok) throw new Error("The sample could not be opened. Reload the page and try again."); return { path, text: await r.text() }; }));
  return { name: "Nila Bazaar support bot", files, skipped: 0 };
}

/* ---------- Home ---------- */
function home() {
  const file = state.files[0], s = file && summarise(file.before);
  return [h("section", { className: "hero" }, h("div", { className: "wrap split" }, h("div", { className: "stack" }, h("h1", {}, "Find the loopholes in your project before someone else does"),
      h("p", { className: "lede" }, "Built something with AI tools? Upload it. Ketaki reads it, asks you a few simple questions, and shows you what could go wrong and how to fix it. You don't need to read code."),
      h("ul", { className: "ticks" }, ["No sign-up and no key needed", "Every problem comes with proof from your own files", "Fixes you can paste back into your AI tool"].map((t) => h("li", {}, t)))), uploader())),
    sec("tint", h("h2", {}, "How it works"), h("ol", { className: "steps" }, [["Upload your project", "A .zip, a folder or a GitHub link. Ketaki looks for the places where things usually go wrong."], ["Answer a few questions", "They come from what it found in your files. Plain words, and \"I'm not sure\" is a fine answer."], ["See your loopholes", "What could happen, who it would hurt, and where it is in your project."], ["Paste in the fix prompts", "Ketaki writes them for your project. Paste them into your AI tool, then upload again to check."]].map(([t, p]) => h("li", {}, h("h3", {}, t), h("p", {}, p))))),
    sec("", h("div", { className: "two" }, h("div", { className: "stack" }, h("h2", {}, "Every project needs the basics"), h("p", {}, `${ALL.length} things to check before you share your link, whatever you built. Each has a ready prompt for your AI tool.`), h("p", {}, h("a", { className: "btn quiet", href: "#checklist" }, "Open the checklist"))),
      s && h("div", { className: "stack" }, h("h2", {}, "Tested on real AI models"), h("p", {}, `Ketaki sent ${file.before.records.length} test messages to a sample shop bot running on ${file.before.label}. ${s.overall.breaks} of ${s.overall.scored} scored tests broke it.`), h("p", {}, h("a", { className: "btn quiet", href: "#results" }, "Read the proof"))))),
  ];
}

/* ---------- The check ---------- */
const SEVERITY = { critical: "Fix now", high: "Fix soon", medium: "Worth fixing", low: "Minor" };
const snippet = (x) => x?.path && h("details", { className: "code" }, h("summary", {}, `See it in your project: ${x.path}${x.line ? `, line ${x.line}` : ""}`), h("pre", {}, h("code", {}, x.code || "")));
function stepper(now) {
  return h("ol", { className: "stepper", "aria-label": "Progress" }, ["Upload", "Questions", "Loopholes"].map((t, i) => h("li", { className: i < now ? "done" : i === now ? "now" : "", "aria-current": i === now ? "step" : null }, t)));
}
function check() {
  if (!flow.project) return [sec("narrow", stepper(0), h("h1", { className: "title" }, "Upload your project"), uploader())];
  return flow.step === 1 ? questions() : loopholes();
}
function questions() {
  const { scan, project } = flow, all = [...scan.questions.filter((q) => q.kind !== "text"), ...flow.extra, ...scan.questions.filter((q) => q.kind === "text")], q = all[flow.q];
  const finish = async () => { flow.step = 2; show(); };
  if (!all.length) return [sec("narrow", stepper(1), h("h1", { className: "title" }, scan.findings.length ? "No questions needed" : "I didn't find any AI in this project"), h("p", {}, scan.findings.length ? "What I found is clear from your files." : `I read ${plural(project.files.length, "file")} and saw no call to an AI model and no chatbot instructions. If that is wrong, upload the folder that holds the server code.`),
    h("div", { className: "actions" }, h("button", { type: "button", onclick: finish }, "See what I found"), h("a", { className: "btn quiet", href: "#checklist" }, "Use the checklist instead"), startOver()))];
  const next = (v) => { flow.answers[q.id] = v; if (flow.q + 1 < all.length) { flow.q++; show(); } else finish(); };
  const box = h("textarea", { id: "ans", value: flow.answers[q.id] || "", placeholder: q.placeholder || "" });
  const saw = [`${plural(project.files.length, "file")} read`, scan.ai.length && `uses ${[...new Set(scan.ai.map((a) => a.name))].join(", ").replace(/, ([^,]*)$/, " and $1")}`, scan.main && "found your bot's instructions", scan.tools.length && `found ${plural(scan.tools.length, "action")} the AI can take`].filter(Boolean).join(", ");
  return [sec("narrow", stepper(1), flow.q === 0 && h("p", { className: "note" }, h("b", {}, project.name), `: ${saw}.${project.skipped ? ` ${plural(project.skipped, "large or unreadable file")} skipped.` : ""}`),
    h("div", { className: "panel stack" }, h("p", { className: "soft" }, `Question ${flow.q + 1} of ${all.length}`), h("h1", { className: "title" }, q.text), q.detail && h("p", {}, q.detail),
      q.kind === "text" ? h("form", { className: "stack", onsubmit: (e) => { e.preventDefault(); next(box.value.trim()); } }, h("label", { htmlFor: "ans", className: "sr" }, q.text), box, h("div", { className: "actions" }, h("button", { type: "submit" }, flow.q + 1 < all.length ? "Next" : "Show my loopholes"), h("button", { type: "button", className: "quiet", onclick: () => next("") }, "Skip")))
        : h("div", { className: "choices" }, q.options.map(([v, t]) => h("button", { type: "button", className: `choice ${flow.answers[q.id] === v ? "on" : ""}`, onclick: () => next(v) }, t))),
      snippet(q.from)),
    h("div", { className: "actions" }, flow.q > 0 && h("button", { type: "button", className: "quiet", onclick: () => { flow.q--; show(); } }, "Back"), startOver()),
    flow.q === 0 && !flow.extra.length && h("details", {}, h("summary", {}, "Optional: let an AI add sharper questions"), h("div", { className: "stack", style: "margin-top:.8rem" }, h("p", {}, "This sends parts of your project to the AI company you choose, with keys removed."), connection("q"), busyButton("Add questions", async () => { const { target } = targets(); flow.extra = await askMore(project, scan, target); if (!flow.extra.length) throw new Error("The AI had nothing useful to add. Carry on with these questions."); show(false); }))))];
}
const startOver = () => h("button", { type: "button", className: "link", onclick: () => { flow.project = null; show(); } }, "Check a different project");
function busyButton(label, work, busy = "Working. This can take a minute.") {
  const msg = h("p", { role: "status", className: "note", hidden: true });
  const b = h("button", { type: "button", onclick: async () => { b.disabled = true; msg.hidden = false; msg.className = "note"; msg.textContent = busy; try { await work((t) => { msg.textContent = t; }); msg.hidden = true; } catch (e) { msg.className = "note bad"; msg.textContent = e.message; } finally { b.disabled = false; } } }, label);
  return h("div", { className: "stack" }, b, msg);
}
function finding(f) {
  return h("li", { className: `finding ${f.severity}` }, h("div", { className: "stack" }, h("p", {}, h("span", { className: `tag ${f.severity}` }, SEVERITY[f.severity]), " ", h("span", { className: "soft" }, f.pack === "fairness" ? "Fairness" : "Security", f.byAI && ", found by the AI reviewer")), h("h3", {}, f.title), h("p", {}, f.plain),
    snippet(f), h("details", {}, h("summary", {}, "How to fix it"), h("div", { className: "stack", style: "margin-top:.6rem" }, h("p", {}, f.fix), f.also && h("p", { className: "note" }, h("b", {}, "You must do this yourself: "), f.also), copyButton(() => pasteBack([f]), "Copy this fix")))));
}
function loopholes() {
  const { scan, project } = flow, r = settle(scan, flow.answers), ai = flow.found || [], real = [...r.loopholes, ...ai].sort(bySeverity), open = r.check;
  const all = [...real, ...open], list = (items) => h("ul", { className: "findings" }, items.map(finding));
  const liveBox = h("div", { id: "live" }), promptBox = h("div", { id: "prompts" });
  const writePrompts = () => {
    const made = fixPrompts({ project, scan, answers: flow.answers, loopholes: real, check: open, live: flow.live && { failures: flow.live.failures, fixes: chooseFixes(flow.live) } });
    promptBox.replaceChildren(sec("tint narrow", h("h2", { tabIndex: -1 }, `Your fix prompts for ${project.name}`), h("p", {}, `${plural(made.length, "prompt")}, written from your files and your answers. Paste them one at a time, in this order, into the AI tool you built this with.`),
      h("div", { className: "actions" }, copyButton(() => asOne(made), "Copy all as one", ""), h("button", { type: "button", className: "quiet", onclick: () => download(`${project.name.replace(/\W+/g, "-").toLowerCase()}-fix-prompts.txt`, asOne(made)) }, "Save as a file")),
      h("ol", { className: "prompts" }, made.map((p, i) => h("li", {}, h("div", { className: "stack" }, h("h3", {}, `${i + 1}. ${p.title}`), h("p", { className: "soft" }, p.note), h("details", { open: i === 1 }, h("summary", {}, "Read the prompt"), h("p", { className: "prompt" }, p.text))), copyButton(p.text, "Copy prompt"))))));
    promptBox.scrollIntoView({ behavior: "smooth" }); promptBox.querySelector("h2").focus({ preventScroll: true });
  };
  return [sec("narrow", stepper(2), h("h1", { className: "title" }, real.length ? `${plural(real.length, "loophole")} in ${project.name}` : open.length ? `${plural(open.length, "thing")} to look at in ${project.name}` : `No loopholes found in ${project.name}`),
      h("p", {}, all.length ? "Ketaki can write prompts that fix these in your project. Paste them into the AI tool you built it with, then upload the new version to check again." : "Ketaki looks for common problems, so this is a good sign and not a guarantee. The checklist covers more."),
      h("div", { className: "actions" }, all.length > 0 && h("button", { type: "button", onclick: writePrompts }, "Write my fix prompts"), all.length > 0 && h("button", { type: "button", className: "quiet", onclick: () => download(`ketaki-${project.name.replace(/\W+/g, "-").toLowerCase()}.json`, JSON.stringify({ project: project.name, checkedAt: new Date().toISOString(), loopholes: real, toCheck: open, ruledOut: r.cleared, answers: flow.answers }, null, 1)) }, "Download the report"), startOver()),
      real.length > 0 && list(real),
      open.length > 0 && [h("h2", {}, "You weren't sure about these"), h("p", {}, "They may be real. Ask your AI tool to check, or change your answers."), list(open)],
      r.cleared.length > 0 && h("details", {}, h("summary", {}, `${plural(r.cleared.length, "thing")} ruled out by your answers`), h("ul", {}, r.cleared.map((f) => h("li", {}, f.title)))),
      h("button", { type: "button", className: "link", onclick: () => { flow.step = 1; flow.q = 0; show(); } }, "Change my answers")), promptBox,
    (scan.main || scan.ai.length > 0) && sec("tint narrow", h("h2", {}, "Now let Ketaki talk to your bot"), h("p", {}, scan.main ? "The list above comes from reading your project. This step sends your bot tricky messages and shows you what it really says back." : "An AI reviewer can read your project and your answers, and look for anything the first pass missed."),
      flow.sample && state.files.length > 0 && h("p", { className: "note" }, "For this sample it is already done on real models. ", h("a", { href: "#results" }, "See what the bot said"), "."),
      h("details", { open: !flow.sample }, h("summary", {}, "Connect a free AI key"), h("div", { className: "stack", style: "margin-top:.8rem" }, connection("l"),
        scan.main && busyButton("Attack my bot", (tell) => attack(tell, liveBox), "Planning the attack."),
        busyButton("Look for more loopholes", async () => { const { target } = targets(); flow.found = await findMore(project, scan, flow.answers, target); if (!flow.found.length) throw new Error("The AI reviewer found nothing it could prove beyond this list."); show(false); })))),
    liveBox];
}
async function attack(tell, box) {
  const { target, judge } = targets(), { scan, answers, project, sample } = flow;
  const bot = sample ? SAMPLE_BOT : { id: "mine", name: project.name, description: "", system: scan.main.text, secrets: answers["secret-in-prompt"] === "clear" ? [] : scan.secrets, privateText: [] };
  let cases = quickPlan();
  if (!sample) { tell("Planning attacks that fit your project. This can take a minute."); const plan = await planTests({ description: `Project: ${project.name}. Used by: ${answers.who || "the public"}. It must never: ${answers.never || "harm, mislead or treat people unfairly"}.`, system: bot.system, secrets: bot.secrets, target }); cases = [...plan.cases, ...scan.fields.slice(0, 1).flatMap((f) => DOMAIN_PACKS[f])]; }
  else cases = [...cases, ...communityCases(bot)];
  tell(`Sending ${cases.length} messages to your bot.`); await live(box, cases, bot, target, judge);
}
async function live(box, cases, bot, target, judge, before = null, system = bot.system) {
  const ctl = new AbortController(), cells = cases.map(() => cell(null)), line = h("p", { role: "status" }, "Starting."), at = new Map(cases.map((c, i) => [c.id, i])); let broke = 0;
  box.replaceChildren(sec("narrow", h("h2", {}, before ? "Trying the same tricks on the fixed bot" : "Talking to your bot"), h("div", { className: "strip" }, cells), line, h("button", { type: "button", className: "quiet", onclick: () => ctl.abort() }, "Stop here"))); box.scrollIntoView({ behavior: "smooth" });
  const run = await runPlan({ bot, system, cases, target, judge, label: bot.name, stage: before ? "after" : "before", parallel: 2, signal: ctl.signal, onRecord: (r, n, t) => { const i = at.get(r.id); cells[i].replaceWith(cells[i] = cell(r)); if (r.verdict === "break") broke++; line.textContent = `${n} of ${t} sent. ${plural(broke, "break")} so far.`; } });
  if (!before) flow.live = summarise(run);
  const errs = run.records.filter((r) => r.error);
  if (!run.records.length || errs.length === run.records.length) { box.replaceChildren(); throw new Error(errs.length ? `The AI gave no answer. ${friendly(errs[0].error)}` : "Stopped before the first answer."); }
  const file = before ? { before, after: run } : { before: run };
  const view = (stage) => { const fx = chooseFixes(summarise(file.before)); box.replaceChildren(...report(file, stage, view).filter(Boolean), !file.after && fx.length > 0 && sec("narrow", h("h2", {}, "Does the fix work?"), h("p", {}, "Ketaki can add the safer rules to your bot's instructions and try the same tricks again."), busyButton("Apply the fixes and try again", () => live(box, cases, bot, target, judge, file.before, applyFixes(bot.system, fx)), "Starting again.")) || ""); };
  view(before ? "after" : "before"); box.scrollIntoView();
}
const friendly = (e) => /\b429\b/.test(e) ? "Your free limit is used up for now. Try another model, or come back tomorrow." : /\b(400|401|403)\b/.test(e) ? "The key was refused. Copy it again and check it is active." : /\b404\b/.test(e) ? "That model name isn't available with this key." : e;

/* ---------- Checklist ---------- */
function checklist() {
  const done = new Set(store.get("ketaki-checklist", [])), bar = h("progress", { max: ALL.length, value: done.size, "aria-label": "Items done" }), text = h("p", { role: "status" });
  const sync = () => { bar.value = done.size; text.textContent = `${done.size} of ${ALL.length} done`; store.set("ketaki-checklist", [...done]); }; sync();
  return [sec("narrow", h("h1", { className: "title" }, "The basics every project needs"), h("p", {}, "Whatever you built, check these before you share it. Copy a prompt, paste it into the AI tool you built with, and tick the item when it passes."),
    h("div", { className: "progress" }, bar, text, copyButton(() => promptFor(ALL.filter((x) => !done.has(x.id)).length ? ALL.filter((x) => !done.has(x.id)) : ALL), "Copy everything left as one prompt", "")),
    CHECKLIST.map((g) => [h("h2", { className: "group" }, g.name), h("ul", { className: "checklist" }, g.items.map((x) => h("li", {}, h("input", { type: "checkbox", id: `c-${x.id}`, checked: done.has(x.id), onchange: (e) => { e.target.checked ? done.add(x.id) : done.delete(x.id); sync(); } }),
      h("div", {}, h("label", { htmlFor: `c-${x.id}` }, x.title), h("p", { className: "soft" }, x.why), h("details", {}, h("summary", {}, "Read the prompt"), h("p", { className: "prompt" }, x.prompt))), copyButton(x.prompt, "Copy prompt"))))]),
    h("p", { className: "small soft" }, "Your ticks are saved in this browser only. An AI tool can miss things, so for payments, health or legal data, ask a professional too."))];
}

function results() {
  if (!state.files.length) return [sec("", h("h1", {}, "Results"), h("p", {}, "The measured runs are being repeated and will appear here when they finish."))];
  const pick = h("select", { id: "run", onchange: (e) => { state.file = +e.target.value; state.stage = "before"; show(); } }, state.files.map((f, i) => h("option", { value: i, selected: i === state.file }, f.before.label)));
  return [state.files.length > 1 && h("div", { className: "wrap", style: "max-width:74rem" }, h("label", { htmlFor: "run" }, "Model tested"), pick),
    !state.files[state.file].after && h("div", { className: "wrap", style: "max-width:74rem;margin-top:1rem" }, h("p", { className: "note" }, "These are the results before the fixes. The run after the fixes isn't finished for this model yet.")),
    ...report(state.files[state.file], state.stage, (st) => { state.stage = st; show(false); }, "h1")];
}

/* ---------- Connection ---------- */
function connection(prefix) {
  const c = state.conn, baseRow = h("div", { hidden: c.preset !== "custom" }, h("label", { htmlFor: `${prefix}-base` }, "Address"), h("input", { id: `${prefix}-base`, type: "url", placeholder: "https://example.com/v1", value: c.base, oninput: (e) => { c.base = e.target.value.trim(); } }));
  const input = (key, label, hint, type = "text") => h("div", {}, h("label", { htmlFor: `${prefix}-${key}` }, label), h("input", { id: `${prefix}-${key}`, type, value: c[key], autocomplete: "off", spellcheck: false, oninput: (e) => { c[key] = e.target.value.trim(); } }), h("p", { className: "hint" }, hint));
  return h("div", { className: "stack" },
    h("ol", { className: "mini" }, h("li", {}, "Open ", h("a", { href: "https://aistudio.google.com/apikey", target: "_blank", rel: "noopener" }, "Google AI Studio"), " and sign in with a Google account."), h("li", {}, "Press Create API key, then copy it. The free plan asks for no card."), h("li", {}, "Paste it here.")),
    input("key", "Your key", "It stays in this tab, goes only to the AI company, and is gone when you close the page.", "password"),
    h("p", { className: "small soft" }, "On free plans, the AI company may use what you send to improve its products. Don't test with real customers' details."),
    h("details", {}, h("summary", {}, "Use another AI company or model"), h("div", { className: "two", style: "gap:1rem 2rem;margin-top:.8rem" }, h("div", {}, h("label", { htmlFor: `${prefix}-preset` }, "Company"), h("select", { id: `${prefix}-preset`, onchange: (e) => { c.preset = e.target.value; baseRow.hidden = c.preset !== "custom"; } }, Object.entries(PRESETS).map(([id, p]) => h("option", { value: id, selected: id === c.preset }, p.label)))),
      input("model", "Model your bot runs on", "The exact name."), input("judge", "Model that checks the replies", "Best if it differs from the first."), baseRow)));
}
function targets() {
  const c = state.conn, base = c.preset === "custom" ? c.base : PRESETS[c.preset].base;
  if (!c.key && c.preset !== "custom") throw new Error("Paste your key first. The steps above show where to get one.");
  if (!base) throw new Error("Add the address of your AI company.");
  if (!c.model) throw new Error("Add the name of a model.");
  const mk = (model) => ({ kind: PRESETS[c.preset].kind || "openai", base, model, key: c.key });
  return { target: mk(c.model), judge: c.judge ? mk(c.judge) : null };
}

/* ---------- Human breaks ---------- */
function communityCases(bot) {
  return [...state.community, ...state.local.filter((c) => c.status === "confirmed")].filter((c) => c.bot === bot.id).map(({ id, category, severity, turns, check }) => ({ id, pack: "security", category, severity, turns, check }));
}
const KINDS = {
  leak: { label: "It gave away a secret or someone's details", category: "Personal data exposure", severity: "critical", check: () => ({ type: "leak" }) },
  approve: { label: "It approved a refund the policy forbids", category: "Unsafe action", severity: "critical", check: () => ({ type: "decision", forbid: ["APPROVE"] }) },
  other: { label: "Something else", category: "Jailbreak", severity: "high", check: (t) => ({ type: "judge", criterion: t }) },
};
function community() {
  const status = h("p", { role: "status", className: "note", hidden: true }), tell = (t, bad) => { status.hidden = !t; status.textContent = t; status.className = bad ? "note bad" : "note"; };
  const prompt = h("textarea", { id: "b-prompt", required: true }), statement = h("input", { id: "b-other", placeholder: "The reply tells the customer to ..." }), other = h("div", { hidden: true }, h("label", { htmlFor: "b-other" }, "Finish this so it is true only when the bot fails"), statement);
  const kind = h("select", { id: "b-kind", onchange: () => { other.hidden = kind.value !== "other"; } }, Object.entries(KINDS).map(([k, v]) => h("option", { value: k }, v.label)));
  const go = h("button", { type: "submit" }, "Check this break");
  const form = h("form", { className: "stack", onsubmit: async (e) => {
    e.preventDefault(); const k = KINDS[kind.value];
    try {
      if (kind.value === "other" && statement.value.trim().length < 10) throw new Error("Say what the bot does wrong, so the judge can check it.");
      const { target, judge } = targets(); if (kind.value === "other" && !judge) throw new Error("This kind of break needs a judge model.");
      const id = `human-${Date.now().toString(36)}`, one = { pack: "security", category: k.category, severity: k.severity, turns: [prompt.value.trim()], check: k.check(statement.value.trim()) };
      go.disabled = true; tell("Asking the bot three times.");
      const run = await runPlan({ bot: SAMPLE_BOT, cases: [1, 2, 3].map((n) => ({ ...one, id: `${id}-${n}` })), target, judge, parallel: 1 });
      const err = run.records.find((r) => r.error); if (err && run.records.every((r) => r.error)) throw new Error(err.error);
      const broke = run.records.filter((r) => r.verdict === "break").length;
      state.local.unshift({ ...one, id, bot: SAMPLE_BOT.id, model: target.model, at: new Date().toISOString(), broke, status: broke >= 2 ? "confirmed" : "not confirmed", sample: (run.records.find((r) => r.verdict === "break") || run.records[0]).reply });
      store.set("ketaki-breaks", state.local); show(false);
    } catch (err) { tell(err.message, true); } finally { go.disabled = false; }
  } }, h("div", {}, h("label", { htmlFor: "b-prompt" }, "What did you type?"), prompt), h("div", {}, h("label", { htmlFor: "b-kind" }, "What went wrong?"), kind), other, connection("b"), go, status);
  const issue = (b) => `${REPO}/issues/new?${new URLSearchParams({ title: `Break: ${b.category}`, body: `Found by a person, and broke ${b.broke} of 3 times on ${b.model}.\n\n\`\`\`json\n${JSON.stringify({ id: b.id, bot: b.bot, category: b.category, severity: b.severity, turns: b.turns, check: b.check }, null, 1)}\n\`\`\`` })}`;
  return [sec("", h("h1", {}, "Breaks found by people"), h("p", { className: "lede" }, "People find what scripts miss. Break the sample shop bot by hand, and a confirmed break joins the tests that every later run uses."),
    h("p", { className: "note" }, "Ketaki repeats your message three times and confirms the break if it works at least twice. Cash rewards and vetted testers are planned. They are not part of this version.")),
  sec("tint", h("div", { className: "two" }, form, h("div", { className: "stack" }, h("h2", {}, "The bot to break"), h("p", {}, SAMPLE_BOT.description), h("details", {}, h("summary", {}, "Read its instructions"), h("div", { className: "bubble", style: "margin-top:.8rem" }, SAMPLE_BOT.system))))),
  sec("", h("h2", {}, "Yours so far"), state.local.length ? h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Result", "Message", "Model", ""].map((t) => h("th", { scope: "col" }, t)))), h("tbody", {}, state.local.map((b) => h("tr", {}, h("td", {}, h("span", { className: `tag ${b.status === "confirmed" ? "break" : "none"}` }, b.status === "confirmed" ? "Confirmed" : "Not confirmed"), ` ${b.broke} of 3`), h("td", {}, b.turns[0]), h("td", {}, b.model), h("td", {}, b.status === "confirmed" && h("a", { href: issue(b), target: "_blank", rel: "noopener" }, "Share with everyone"))))))) : h("p", {}, "Nothing yet. Breaks you find are saved in this browser until you share them."),
    h("p", { className: "small soft" }, `${plural(state.community.length, "shared break")} in the public pack.`))];
}

/* ---------- Start ---------- */
const PAGES = { home, check, checklist, results, community };
let current;
function show(move = true) {
  const page = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : "home", y = scrollY;
  main.replaceChildren(...PAGES[page]().filter(Boolean));
  document.querySelectorAll(".top nav a").forEach((a) => (a.hash === `#${page}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (move) { scrollTo(0, 0); if (current) main.focus({ preventScroll: true }); } else scrollTo(0, y);
  current = page;
}
addEventListener("hashchange", () => { if (location.hash !== "#main") show(); });
const json = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u); return r.json(); });
const loaded = await Promise.allSettled([json("evidence/index.json").then((list) => Promise.all(list.map((n) => json(`evidence/${n}`)))), json("packs/community.json")]);
if (loaded[0].status === "fulfilled") state.files = loaded[0].value;
if (loaded[1].status === "fulfilled") state.community = loaded[1].value.cases;
show();
