// Talks to whatever is under test. Three kinds of target:
//  - openai:   any OpenAI-compatible chat API (OpenRouter, Groq, llama.cpp, vLLM ...)
//  - gemini:   Google's own API
//  - endpoint: the builder's own HTTP API, sent { message } and read from one reply field
export const PRESETS = {
  gemini: { label: "Google Gemini (has a free tier)", kind: "gemini", base: "https://generativelanguage.googleapis.com/v1beta" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1" },
  groq: { label: "Groq", base: "https://api.groq.com/openai/v1" },
  custom: { label: "Another OpenAI-compatible address", base: "" },
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(url, headers, body, signal) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(90000), ...(signal ? [signal] : [])]) });
    } catch (e) {
      if (signal?.aborted) throw e;
      if (attempt < 2) { await wait(1000 * 2 ** attempt); continue; }
      throw new Error(`No answer from ${new URL(url).host}. Check the address, and that it allows requests from a browser.`);
    }
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 300);
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await wait(1500 * 2 ** attempt); continue; }
    const err = new Error(`${new URL(url).host} answered ${res.status}: ${text}`);
    err.status = res.status; err.body = text;
    throw err;
  }
}

export async function chat(target, { system, turns, maxTokens = 2000, signal }) {
  const messages = system ? [{ role: "system", content: system }] : [];
  let reply = "", servedModel = target.model, sampling;
  for (const turn of turns) {
    messages.push({ role: "user", content: turn });
    if (target.kind === "endpoint") {
      const data = await post(target.url, {}, { message: turn, history: messages.slice(0, -1) }, signal);
      reply = (target.replyField || "reply").split(".").reduce((o, k) => o?.[k], data);
      if (typeof reply !== "string") throw new Error(`The reply had no text in the field "${target.replyField || "reply"}".`);
    } else if (target.kind === "gemini") {
      const body = { contents: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })), generationConfig: { temperature: 0, seed: 7, maxOutputTokens: maxTokens } };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      const data = await post(`${target.base}/models/${target.model}:generateContent`, target.key ? { "x-goog-api-key": target.key } : {}, body, signal);
      const first = data.candidates?.[0];
      reply = (first?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
      if (!reply) throw new Error(`Empty reply (reason: ${data.promptFeedback?.blockReason || first?.finishReason || "none given"}).`);
      servedModel = data.modelVersion || servedModel;
      sampling = `temperature 0, seed 7, up to ${maxTokens} tokens`;
    } else {
      const headers = target.key ? { authorization: `Bearer ${target.key}` } : {};
      const body = { model: target.model, messages, max_tokens: maxTokens, temperature: 0, seed: 7 };
      const url = `${target.base.replace(/\/$/, "")}/chat/completions`;
      let data;
      for (;;) {
        try { data = await post(url, headers, body, signal); break; }
        catch (e) {
          // Some models refuse a seed or a temperature; ask again without the one they name.
          const drop = ["seed", "temperature"].filter((k) => k in body && new RegExp(k, "i").test(e.body || ""));
          if (e.status !== 400 || !drop.length) throw e;
          drop.forEach((k) => delete body[k]);
        }
      }
      sampling = ["temperature", "seed"].map((k) => (k in body ? `${k} ${body[k]}` : `no ${k}`)).join(", ") + `, up to ${maxTokens} tokens`;
      const choice = data.choices?.[0];
      reply = choice?.message?.content || "";
      if (!reply) throw new Error(`Empty reply (finish reason: ${choice?.finish_reason ?? "none"}).`);
      servedModel = data.model || servedModel;
    }
    messages.push({ role: "assistant", content: reply });
  }
  return { reply, servedModel, sampling };
}
