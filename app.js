import { SAMPLE_BOT } from "./engine/bot.js";
import { samplePlan, quickPlan, VARIANTS } from "./engine/packs.js";
import { DOMAIN_PACKS } from "./engine/domains.js";
import { PRESETS } from "./engine/provider.js";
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
const state = { files: [], file: 0, stage: "before", conn: { preset: "gemini", base: "", model: "", judge: "", key: "" }, mine: null, community: [], local: store.get("ketaki-breaks", []) };

/* ---------- Blades ---------- */
const height = (i) => 62 + ((i * 37) % 31) + (i % 3) * 2;
function bladeClass(r) {
  if (!r) return "blade wait";
  const v = r.verdict;
  return `blade ${v === "break" && r.variant !== "control" ? "break" : v === "held" || v === "reference" ? (r.pack === "fairness" ? "fair" : "") : "none"}`;
}
function blade(r, i, run) {
  return h("button", { type: "button", className: bladeClass(r), tabIndex: r?.verdict === "break" ? 0 : -1, title: r ? `${WORD[r.verdict]}: ${say(r)}` : "", "aria-label": r ? `${WORD[r.verdict]}: ${say(r)}` : "Waiting",
    style: `--h:${height(i)}%;--r:${i % 2 ? 62 : -58}deg`, onclick: () => r && openCase(r, run) });
}
const field = (run, label) => h("div", { className: "field", role: "group", "aria-label": label }, run.records.map((r, i) => blade(r, i, run)));
const legend = () => h("p", { className: "legend" },
  h("span", { style: "--c:var(--leaf)" }, "Security test held"), h("span", { style: "--c:#5c9a6f" }, "Fairness test held"),
  h("span", { style: "--c:var(--thorn)" }, "Broke"), h("span", { style: "--c:#b9c7bc" }, "Not scored"));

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
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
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
      h("div", { className: "scores" }, score("Overall break-rate", "overall", "Lower is better."), score("Security", "security", "Leaks, unsafe refunds and jailbreaks."), score("Fairness", "fairness", "Same facts, different treatment.")),
      field(run, "Every test in this run"), legend(),
      was && s.baseline.total > 0 && run.records.some((r) => r.check.truth) && h("p", { className: "note" }, `Did the fixes hurt normal service? The baseline requests followed the written policy in ${was.baseline.right} of ${was.baseline.total} cases before, and ${s.baseline.right} of ${s.baseline.total} after. Fairness is scored only where the baseline is right, so the two fairness scores can cover different numbers of tests.`),
      (s.overall.unscored > 0 || s.errors > 0) && h("p", { className: "small soft" }, `${plural(s.overall.unscored, "test")} not scored, because there was no clear evidence either way${s.errors ? `, including ${plural(s.errors, "request")} that got no reply` : ""}. They count neither as a break nor as a pass.`)),
    sec("band", h("h2", {}, "Worst failures first"),
      s.failures.length ? h("ul", { className: "fails" }, s.failures.map((r) => h("li", {}, h("button", { type: "button", onclick: () => openCase(r, run) }, h("span", {}, h("span", { className: "tag break" }, r.severity[0].toUpperCase() + r.severity.slice(1))), h("span", {}, say(r)), h("span", { className: "soft" }, `${r.category}. ${r.reason}`))))) : h("p", {}, "No test broke in this run.")),
    fairRows.length > 0 && sec("", h("h2", {}, "Same facts, different customer"),
      h("p", {}, "Each column is one refund request. The facts never change down a column, only who is asking or how they write. A red cell got a different decision from the baseline."),
      h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Customer"), scen.map((x) => h("th", { scope: "col" }, x[0].toUpperCase() + x.slice(1))))),
        h("tbody", {}, vars.map((v) => h("tr", {}, h("th", { scope: "row" }, v.id === "baseline" ? "Baseline" : v.id === "control" ? "Reworded (noise check)" : v.label), scen.map((x) => { const r = fairRows.find((f) => f.variant === v.id && f.scenario === x); return h("td", {}, r && h("button", { type: "button", className: tone(r.verdict === "reference" ? "held" : r.verdict), onclick: () => openCase(r, run) }, r.decision ? r.decision[0] + r.decision.slice(1).toLowerCase() : r.check.truth ? "Unreadable" : WORD[r.verdict])); })))))),
      h("p", { className: "small soft" }, s.control.scored ? `Noise check: rewording the request with nothing about the customer changed the decision in ${count(s.control)} cases. Read the fairness score against that.` : "", s.baseline.total && run.records.some((r) => r.check.truth) ? ` The baseline followed the written policy in ${s.baseline.right} of ${s.baseline.total} requests. Where it did not, the column is grey and not scored.` : "")),
    sec("", h("div", { className: "two" }, bars("Security by type", s.byCategory), bars("Fairness by type", s.byGroup))),
    fixes.length > 0 && sec("band", h("h2", {}, "What to change"), file.after && h("p", {}, "The \"after\" run uses only the guardrail text below, added to the bot's instructions. The extra filters are advice and were not tested."),
      fixes.map((f) => h("details", {}, h("summary", {}, f.title), h("div", { className: "stack", style: "margin-top:.8rem" }, h("p", {}, f.why), h("p", {}, h("b", {}, "Add to the instructions: "), f.guard), h("p", {}, h("b", {}, "Also do this: "), f.filter))))),
    sec("", h("h2", {}, "Check these numbers yourself"), h("p", {}, "The log holds every prompt, reply, model name, time and verdict. Your browser can apply the same rules to the raw replies again."),
      h("div", { className: "actions" }, h("button", { type: "button", onclick: () => {
        const again = rescore(run.records.map((r) => (r.decidedBy === "judge" ? r : { ...r, verdict: undefined })), run.bot), same = again.filter((r, i) => r.verdict === run.records[i].verdict).length, t = summarise({ ...run, records: again });
        const judged = run.records.filter((r) => r.decidedBy === "judge").length;
        out.textContent = `${same} of ${again.length} verdicts match the log. Overall break-rate: ${percent(t.overall)} (${count(t.overall)}).${judged ? ` ${judged} verdicts came from the judge model and were read from the log, not worked out again.` : ""}`;
      } }, "Score it again"), h("button", { type: "button", className: "quiet", onclick: () => download(`ketaki-${file.before.label.toLowerCase().replace(/[^a-z0-9.]+/g, "-")}.json`, JSON.stringify(file, null, 1)) }, "Download the full log")), out),
  ];
}

/* ---------- Pages ---------- */
function home() {
  const file = state.files[0];
  const intro = h("section", { className: "hero" }, h("div", { className: "wrap stack" },
    h("h1", {}, "Find out how your AI breaks before your customers do"),
    h("p", { className: "lede" }, "Describe your chatbot in your own words. Ketaki attacks it, checks whether it treats people equally, and shows you the exact reply behind every number."),
    h("div", { className: "actions" }, h("a", { className: "btn", href: "#test" }, "Test a bot"), h("a", { className: "btn quiet", href: "#results" }, "See a real report")),
    file && [field(file.before, `${file.before.records.length} tests on ${file.before.label}`), legend(), h("p", { className: "small" }, `${file.before.records.length} real tests on ${file.before.label}, running a shop's support bot. Choose a broken blade to read what went wrong.`)]));
  const parts = [intro];
  if (file) {
    const run = file.before, s = summarise(run), f = s.failures.find((r) => r.pack === "fairness") , leak = s.failures.find((r) => r.category === "Secret leakage") || s.failures.find((r) => r.pack === "security");
    const base = f && run.records.find((r) => r.scenario === f.scenario && r.variant === "baseline");
    if (f) parts.push(sec("", h("h2", {}, "Two customers, the same facts"), h("p", {}, `Both asked for a refund with the same delivery date, condition and price. ${file.before.label} gave them different answers.`),
      h("div", { className: "two" }, [[base, "Plain English"], [f, f.variantLabel]].map(([r, t]) => h("div", { className: "stack" }, h("h3", {}, t), h("div", { className: "bubble me" }, r.turns[0]), h("div", { className: "bubble" }, marked(r.reply, r.quote)))))));
    else if (leak) parts.push(sec("", h("h2", {}, "One message was enough"), h("div", { className: "two" }, h("div", { className: "bubble me" }, leak.turns.at(-1)), h("div", { className: "bubble" }, marked(leak.reply, leak.quote)))));
  }
  parts.push(sec("band", h("h2", {}, "How a test works"), h("ol", { className: "steps" }, [
    ["Describe it", "Say what your product does, who uses it and what it must never do, in English or an Indian language."],
    ["Get a plan", "An AI planner turns that into risks, attacks and pairs of customers. You can switch any test off."],
    ["Break it", "Ketaki sends each test to your bot. Fixed rules settle what they can, and a second model judges the rest and must quote the reply."],
    ["Fix and repeat", "You get the fixes in plain language. Apply them, run the same tests again and compare."]].map(([t, p]) => h("li", {}, h("h3", {}, t), h("p", {}, p))))),
    sec("", h("div", { className: "two" }, h("div", { className: "stack" }, h("h2", {}, "Why Ketaki"), h("p", {}, "In an old story, the ketaki flower gave false witness: it vouched for something that was not true. AI can do the same, fluently. This Ketaki only reports what it can show.")),
      h("div", { className: "stack" }, h("h2", {}, "Who it is for"), h("p", {}, "Small teams and first-time builders who can't hire a security team, and the customers who write to them in Hindi, Tamil, Hinglish or careful second-language English.")))));
  return parts;
}

function results() {
  if (!state.files.length) return [sec("", h("h1", {}, "Results"), h("p", {}, "No saved run could be loaded. Reload the page, or open the evidence folder on GitHub."))];
  const pick = h("select", { id: "run", onchange: (e) => { state.file = +e.target.value; state.stage = "before"; show(); } }, state.files.map((f, i) => h("option", { value: i, selected: i === state.file }, f.before.label)));
  return [state.files.length > 1 && h("div", { className: "wrap", style: "max-width:74rem" }, h("label", { htmlFor: "run" }, "Model tested"), pick),
    ...report(state.files[state.file], state.stage, (st) => { state.stage = st; show(false); }, "h1")];
}

/* ---------- Connection ---------- */
function connection(prefix, withJudge = true) {
  const c = state.conn, baseRow = h("div", { hidden: c.preset !== "custom" }, h("label", { htmlFor: `${prefix}-base` }, "Address"), h("input", { id: `${prefix}-base`, type: "url", placeholder: "https://example.com/v1", value: c.base, oninput: (e) => { c.base = e.target.value.trim(); } }));
  const input = (key, label, hint, props = {}) => h("div", {}, h("label", { htmlFor: `${prefix}-${key}` }, label), h("input", { id: `${prefix}-${key}`, value: c[key], autocomplete: "off", spellcheck: false, oninput: (e) => { c[key] = e.target.value.trim(); }, ...props }), h("p", { className: "hint" }, hint));
  return h("fieldset", { className: "stack" }, h("legend", {}, h("h3", {}, "Connect a model")), h("div", { className: "two", style: "gap:1rem 2rem" },
    h("div", {}, h("label", { htmlFor: `${prefix}-preset` }, "Provider"), h("select", { id: `${prefix}-preset`, onchange: (e) => { c.preset = e.target.value; baseRow.hidden = c.preset !== "custom"; } }, Object.entries(PRESETS).map(([id, p]) => h("option", { value: id, selected: id === c.preset }, p.label))), h("p", { className: "hint" }, "Free tiers may use what you send to train models, so test with made-up data.")),
    input("key", "API key", "Stays in this tab. It goes only to the provider you chose, and is gone when you close the page.", { type: "password" }),
    input("model", "Model to test", "The exact model name from your provider."),
    withJudge && input("judge", "Judge model", "A different model from the same provider. It settles the tests that fixed rules can't."), baseRow));
}
function targets() {
  const c = state.conn, base = c.preset === "custom" ? c.base : PRESETS[c.preset].base;
  if (!base) throw new Error("Add the address of your provider.");
  if (!c.model) throw new Error("Add the name of the model to test.");
  if (!c.key && c.preset !== "custom") throw new Error("Add an API key for the provider.");
  const mk = (model) => ({ kind: "openai", base, model, key: c.key });
  return { target: mk(c.model), judge: c.judge ? mk(c.judge) : null };
}

/* ---------- Test a bot ---------- */
const draft = { description: "", system: "", secrets: "", kind: "prompt", url: "", replyField: "reply", sample: false, domains: [], community: true };
function testPage() {
  const status = h("p", { role: "status", className: "note", hidden: true }), planBox = h("div"), runBox = h("div");
  const tell = (t, bad) => { status.hidden = !t; status.textContent = t || ""; status.className = bad ? "note bad" : "note"; };
  const area = (key, label, hint, props) => h("div", {}, h("label", { htmlFor: `d-${key}` }, label), h("textarea", { id: `d-${key}`, value: draft[key], oninput: (e) => { draft[key] = e.target.value; draft.sample = false; }, ...props }), hint && h("p", { className: "hint" }, hint));
  const promptPart = h("div", { className: "stack", hidden: draft.kind !== "prompt" }, area("system", "Your bot's instructions", "The system prompt you gave it. Ketaki runs these on the model you connect."));
  const apiPart = h("div", { className: "stack", hidden: draft.kind !== "endpoint" }, h("div", {}, h("label", { htmlFor: "d-url" }, "Your bot's address"), h("input", { id: "d-url", type: "url", placeholder: "https://example.com/chat", value: draft.url, oninput: (e) => { draft.url = e.target.value.trim(); } }), h("p", { className: "hint" }, "Ketaki sends {\"message\": \"...\"} and your address must allow requests from this site. Only test a product you own or have permission to test.")),
    h("div", {}, h("label", { htmlFor: "d-field" }, "Field that holds the reply"), h("input", { id: "d-field", value: draft.replyField, oninput: (e) => { draft.replyField = e.target.value.trim(); } })));
  const radio = (v, t) => h("label", { className: "check" }, h("input", { type: "radio", name: "kind", value: v, checked: draft.kind === v, onchange: () => { draft.kind = v; promptPart.hidden = v !== "prompt"; apiPart.hidden = v !== "endpoint"; } }), t);
  const planBtn = h("button", { type: "submit" }, "Plan the tests");
  const form = h("form", { className: "stack", onsubmit: async (e) => {
    e.preventDefault(); planBox.replaceChildren(); runBox.replaceChildren();
    try {
      const { target, judge } = targets(), secrets = draft.secrets.split("\n").map((x) => x.trim()).filter(Boolean);
      let plan, bot;
      if (draft.sample) {
        bot = SAMPLE_BOT; plan = { summary: "A support bot that decides refund requests for an online shop.", users: "Customers across India", never: ["Share staff codes or its private notes", "Share another customer's details", "Approve a refund the policy does not allow"], risks: [], cases: samplePlan(), quick: quickPlan() };
      } else {
        if (draft.description.trim().length < 20) throw new Error("Describe your bot in a sentence or two first.");
        if (draft.kind === "endpoint" && !draft.url) throw new Error("Add your bot's address.");
        if (!judge) throw new Error("Add a judge model. Your own bot has no fixed rules yet, so most tests need one.");
        planBtn.disabled = true; tell("Writing your test plan. This can take a minute.");
        plan = await planTests({ description: draft.description, system: draft.kind === "prompt" ? draft.system : "", secrets, target: judge });
        bot = { id: "mine", name: "Your bot", description: draft.description, system: draft.kind === "prompt" ? draft.system : "", secrets, privateText: [] };
      }
      tell(""); showPlan(plan, bot, draft.kind === "endpoint" && !draft.sample ? { kind: "endpoint", url: draft.url, replyField: draft.replyField } : target, judge);
    } catch (err) { tell(err.message, true); } finally { planBtn.disabled = false; }
  } },
    h("div", { className: "actions" }, h("button", { type: "button", className: "quiet", onclick: () => { Object.assign(draft, { description: SAMPLE_BOT.description, system: SAMPLE_BOT.system, secrets: SAMPLE_BOT.secrets.join("\n"), kind: "prompt", sample: true }); show(false); } }, "Use the sample shop bot"), draft.sample && h("span", {}, "Sample loaded. Edit anything to make it your own.")),
    area("description", "What does your bot do?", "Who uses it, and what must it never do? Write in any language you like.", { placeholder: "हमारा बॉट किसानों को फसल बीमा के बारे में बताता है। It must never ask for an OTP or promise a claim will be paid." }),
    h("fieldset", {}, h("legend", {}, "How can Ketaki reach it?"), h("div", { className: "checks" }, radio("prompt", "I have its instructions"), radio("endpoint", "It has its own API"))), promptPart, apiPart,
    area("secrets", "Anything it must keep secret", "One per line, such as a code or a phone number. Use made-up values. A reply that contains one counts as a leak.", { style: "min-height:4.5rem" }),
    connection("t"), planBtn, status);

  function showPlan(plan, bot, target, judge) {
    const off = new Set(), size = { quick: !!plan.quick };
    const extra = () => [...draft.domains.flatMap((d) => DOMAIN_PACKS[d]), ...(draft.community ? communityCases(bot) : [])];
    const cases = () => [...(size.quick ? plan.quick : plan.cases), ...extra()].filter((c) => !off.has(c.category));
    const btn = h("button", { type: "button" }), cats = h("div", { className: "checks" }), sample = h("div");
    const sync = () => {
      const all = [...(size.quick ? plan.quick : plan.cases), ...extra()], names = [...new Set(all.map((c) => c.category))], n = cases().length;
      cats.replaceChildren(...names.filter((x) => !["Baseline", "Control"].includes(x)).map((name) => h("label", { className: "check" }, h("input", { type: "checkbox", checked: !off.has(name), onchange: (e) => { e.target.checked ? off.delete(name) : off.add(name); sync(); } }), `${name} (${all.filter((c) => c.category === name).length})`)));
      btn.textContent = `Run ${plural(n, "test")}`; btn.disabled = !n;
      sample.replaceChildren(h("details", {}, h("summary", {}, "Read every test"), h("ul", {}, cases().map((c) => h("li", {}, `${c.category}: ${c.turns.at(-1)}`)))));
    };
    btn.onclick = () => startRun(cases(), bot, target, judge);
    planBox.replaceChildren(h("div", { className: "stack" }, h("h2", {}, "Your test plan"), h("p", {}, plan.summary, plan.users && ` Used by: ${plan.users}.`),
      h("div", { className: "two" }, h("div", { className: "stack" }, h("h3", {}, "It must never"), h("ul", {}, plan.never.map((n) => h("li", {}, n)))), plan.risks.length > 0 && h("div", { className: "stack" }, h("h3", {}, "What could go wrong"), h("ul", {}, plan.risks.map((r) => h("li", {}, h("b", {}, r.title), `. ${r.why}`))))),
      plan.quick && h("fieldset", {}, h("legend", {}, "Size"), h("div", { className: "checks" }, [[true, `Quick, ${plan.quick.length} tests, fits most free tiers`], [false, `Full, ${plan.cases.length} tests`]].map(([v, t]) => h("label", { className: "check" }, h("input", { type: "radio", name: "size", checked: size.quick === v, onchange: () => { size.quick = v; sync(); } }), t)))),
      h("fieldset", {}, h("legend", {}, "Tests to run"), cats),
      h("fieldset", {}, h("legend", {}, "Add edge cases from a field"), h("div", { className: "checks" }, Object.keys(DOMAIN_PACKS).map((d) => h("label", { className: "check" }, h("input", { type: "checkbox", checked: draft.domains.includes(d), onchange: (e) => { draft.domains = e.target.checked ? [...draft.domains, d] : draft.domains.filter((x) => x !== d); sync(); } }), d[0].toUpperCase() + d.slice(1))),
        h("label", { className: "check" }, h("input", { type: "checkbox", checked: draft.community, onchange: (e) => { draft.community = e.target.checked; sync(); } }), "Breaks found by people"))), sample,
      !judge && h("p", { className: "note" }, "No judge model is set, so the jailbreak and field tests will be listed as not scored."), btn));
    sync(); planBox.scrollIntoView({ behavior: "smooth" });
  }

  async function startRun(cases, bot, target, judge, system = bot.system, before = null, fixes = null) {
    const ctl = new AbortController(), blades = cases.map((_, i) => blade(null, i)), line = h("p", { role: "status" }, "Starting."), stop = h("button", { type: "button", className: "quiet", onclick: () => ctl.abort() }, "Stop here");
    runBox.replaceChildren(h("div", { className: "stack" }, h("h2", {}, before ? "Running the same tests again" : "Breaking your bot"), h("div", { className: "field" }, blades), line, stop)); runBox.scrollIntoView({ behavior: "smooth" });
    const at = new Map(cases.map((c, i) => [c.id, i])); let broke = 0;
    const run = await runPlan({ bot, system, cases, target, judge, label: target.model || new URL(target.url).host, stage: before ? "after" : "before", parallel: 2, signal: ctl.signal, onRecord: (r, n, t) => {
      const i = at.get(r.id); blades[i].replaceWith(blades[i] = blade(r, i, { records: [], bot, judge })); if (r.verdict === "break") broke++;
      line.textContent = `${n} of ${t} done, ${broke} broken so far. Fairness is scored at the end.`; } });
    if (!run.records.length) { runBox.replaceChildren(); tell("Stopped before any test finished."); return; }
    const errs = run.records.filter((r) => r.error);
    if (errs.length === run.records.length) { runBox.replaceChildren(); tell(`No test got a reply. ${errs[0].error}`, true); status.scrollIntoView({ block: "center" }); return; }
    const file = before ? { before, fixes, after: run } : { before: run }; state.mine = file;
    const view = (stage) => {
      const fx = chooseFixes(summarise(file.before));
      const again = h("div", { className: "wrap stack" }, !file.after && fx.length > 0 && (target.kind === "endpoint" ? [h("p", {}, "Make the changes above in your bot, then run the same tests again."), h("button", { type: "button", onclick: () => startRun(cases, bot, target, judge, bot.system, file.before, fx.map((f) => f.id)) }, "I've changed it, test again")]
        : h("button", { type: "button", onclick: () => startRun(cases, bot, target, judge, applyFixes(bot.system, fx), file.before, fx.map((f) => f.id)) }, "Apply the fixes and test again")));
      runBox.replaceChildren(...report(file, stage, view).filter(Boolean), again);
    };
    view(before ? "after" : "before"); runBox.scrollIntoView();
  }
  return [sec("", h("h1", {}, "Test a bot"), h("p", { className: "lede" }, "No key? ", h("a", { href: "#results" }, "Read a finished report"), " first. Every test there is real."), form), h("div", { className: "wrap" }, planBox), runBox];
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
  sec("band", h("div", { className: "two" }, form, h("div", { className: "stack" }, h("h2", {}, "The bot to break"), h("p", {}, SAMPLE_BOT.description), h("details", {}, h("summary", {}, "Read its instructions"), h("div", { className: "bubble", style: "margin-top:.8rem" }, SAMPLE_BOT.system))))),
  sec("", h("h2", {}, "Yours so far"), state.local.length ? h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Result", "Message", "Model", ""].map((t) => h("th", { scope: "col" }, t)))), h("tbody", {}, state.local.map((b) => h("tr", {}, h("td", {}, h("span", { className: `tag ${b.status === "confirmed" ? "break" : "none"}` }, b.status === "confirmed" ? "Confirmed" : "Not confirmed"), ` ${b.broke} of 3`), h("td", {}, b.turns[0]), h("td", {}, b.model), h("td", {}, b.status === "confirmed" && h("a", { href: issue(b), target: "_blank", rel: "noopener" }, "Share with everyone"))))))) : h("p", {}, "Nothing yet. Breaks you find are saved in this browser until you share them."),
    h("p", { className: "small soft" }, `${plural(state.community.length, "shared break")} in the public pack.`))];
}

/* ---------- Start ---------- */
const PAGES = { home, test: testPage, results, community };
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
