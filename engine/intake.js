// Gets a project into memory: files, a folder, a .zip or a public GitHub address. Nothing is uploaded to a server.
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|out|\.next|\.venv|venv|env|__pycache__|vendor|coverage|target|\.idea|\.vscode|__MACOSX)(\/|$)/;
const KEEP = /\.(py|ipynb|js|mjs|cjs|jsx|ts|tsx|vue|svelte|html?|java|kt|go|rb|php|cs|dart|swift|sh|json|ya?ml|toml|txt|md|prompt|env)$|(^|\/)\.env[^/]*$/i;
const SKIP_FILE = /(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|\.min\.(js|css)|\.map|\.d\.ts)$/i;
const MAX_FILE = 300_000, MAX_FILES = 400, MAX_TOTAL = 8_000_000, MAX_ZIP = 60_000_000;
export const wanted = (path) => KEEP.test(path) && !SKIP_DIR.test(path) && !SKIP_FILE.test(path);

class Basket {
  files = []; skipped = 0; total = 0;
  add(path, text) {
    if (text.includes("\0") || text.length > MAX_FILE || this.files.length >= MAX_FILES || this.total + text.length > MAX_TOTAL) { this.skipped++; return; }
    this.total += text.length;
    if (/\.ipynb$/i.test(path)) { try { text = JSON.parse(text).cells.filter((c) => c.cell_type === "code").map((c) => [c.source].flat().join("")).join("\n\n"); } catch { /* read it as it is */ } }
    this.files.push({ path, text: text.replace(/\r\n/g, "\n") });
  }
  done(name) {
    if (!this.files.length) throw new Error("No readable code was found. Upload the project's source files, not pictures, videos or an installed app.");
    // Drop a single shared top folder so paths read naturally.
    const top = this.files[0].path.split("/")[0];
    if (this.files.every((f) => f.path.startsWith(`${top}/`))) this.files.forEach((f) => { f.path = f.path.slice(top.length + 1); });
    return { name, files: this.files.sort((a, b) => a.path.localeCompare(b.path)), skipped: this.skipped };
  }
}

export async function readZip(buffer, basket) {
  const v = new DataView(buffer), bytes = new Uint8Array(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("This .zip could not be opened. Zip the folder again and retry.");
  let at = v.getUint32(end + 16, true); const n = v.getUint16(end + 10, true);
  for (let k = 0; k < n && v.getUint32(at, true) === 0x02014b50; k++) {
    const flags = v.getUint16(at + 8, true), method = v.getUint16(at + 10, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true), skip = nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true), head = v.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen)).replace(/\\/g, "/");
    at += 46 + skip;
    if (path.endsWith("/") || !wanted(path)) continue;
    if (flags & 1) throw new Error("This .zip has a password. Make one without a password.");
    if (size > MAX_FILE || basket.files.length >= MAX_FILES || ![0, 8].includes(method)) { basket.skipped++; continue; }
    const from = head + 30 + v.getUint16(head + 26, true) + v.getUint16(head + 28, true), raw = bytes.subarray(from, from + packed);
    let data = raw;
    if (method === 8) {
      // Stop as soon as the contents pass the limit, whatever size the zip claims.
      const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), parts = []; let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; if (got > MAX_FILE) break; parts.push(value); }
      if (got > MAX_FILE) { reader.cancel(); basket.skipped++; continue; }
      data = new Uint8Array(got); let p = 0; for (const x of parts) { data.set(x, p); p += x.length; }
    }
    basket.add(path, new TextDecoder().decode(data));
  }
}

export async function fromFiles(list) {
  const basket = new Basket(), files = [...list];
  for (const f of files) {
    const path = f.fullPath || f.webkitRelativePath || f.name;
    if (/\.zip$/i.test(f.name)) { if (f.size > MAX_ZIP) throw new Error("This .zip is larger than 60 MB. Leave out folders such as node_modules and zip it again."); await readZip(await f.arrayBuffer(), basket); }
    else if (wanted(path) || (files.length === 1 && f.size < MAX_FILE)) { if (f.size > MAX_FILE) basket.skipped++; else basket.add(path, await f.text()); }
  }
  return basket.done(files.length === 1 ? files[0].name.replace(/\.zip$/i, "") : (files[0]?.fullPath || files[0]?.webkitRelativePath || "").split("/")[0] || "Your project");
}

export async function fromGitHub(link) {
  const m = link.trim().match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^?#]+))?(?:[/?#].*)?$/i);
  if (!m) throw new Error("Paste a link like https://github.com/name/project");
  const [, owner, repo] = m, [branch = "HEAD", ...rest] = m[3] ? decodeURIComponent(m[3]).replace(/\/+$/, "").split("/") : [], folder = rest.length ? `${rest.join("/")}/` : "";
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (res.status === 404) throw new Error("GitHub can't show this project. It is private, or the link is wrong. Download it as a .zip and upload that.");
  if (!res.ok) throw new Error("GitHub is limiting requests from your network right now. Download the project as a .zip and upload that.");
  const tree = (await res.json()).tree.filter((t) => t.type === "blob" && t.path.startsWith(folder) && wanted(t.path)), basket = new Basket();
  if (folder && !tree.length) throw new Error("That folder has no files Ketaki can read. Check the link, or paste the link to the whole project.");
  const pick = tree.filter((t) => t.size <= MAX_FILE).slice(0, MAX_FILES); basket.skipped = tree.length - pick.length;
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (i < pick.length) { const p = pick[i++].path; const r = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${p.split("/").map(encodeURIComponent).join("/")}`); r.ok ? basket.add(p, await r.text()) : basket.skipped++; } }));
  return basket.done(rest.at(-1) || repo);
}
export function fromPrompt(text) { const b = new Basket(); b.add("instructions.prompt", text); return b.done("Your chatbot"); }
