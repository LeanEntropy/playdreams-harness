// feature-reference-page — the side-by-side review page feature-reference.mjs propose writes: each
// candidate frame beside the approved reference frame (when one exists), images inlined as data URIs.
// The orchestrator publishes it to the owner; its sha256 is frozen in the reference-proposed event.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approvedRel, candidateRel } from "./feature-reference-core.mjs";

const dataUri = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/** The side-by-side review page: candidate frames beside the approved reference (when one exists). */
export function reviewPage(root, feature, n, scenarios) {
  const cand = join(root, candidateRel(feature, n));
  const appr = join(root, approvedRel(feature));
  const parts = [
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reference candidate</title><style>:root{--bg:#fff;--fg:#111;--mut:#666}@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#eee;--mut:#999}}body{background:var(--bg);color:var(--fg);font:14px system-ui;margin:16px}table{border-collapse:collapse}td,th{padding:4px 8px;text-align:left;vertical-align:top}img{max-width:180px;height:auto}.m{color:var(--mut)}</style></head><body>`,
  ];
  parts.push(`<h1>${esc(feature)} — candidate ${n}</h1>`);
  for (const s of scenarios) {
    const ev = JSON.parse(readFileSync(join(cand, s, "events.json"), "utf8"));
    const old = existsSync(join(appr, s, "events.json"))
      ? JSON.parse(readFileSync(join(appr, s, "events.json"), "utf8"))
      : null;
    parts.push(
      `<h2>${esc(s)}</h2><p class="m">events: ${esc(ev.events.map((e) => `${e.name}@${e.frame ?? e.tMs}`).join(", ") || "none")}</p>`,
    );
    parts.push(`<table><tr><th>#</th><th>candidate</th><th>approved</th></tr>`);
    ev.frames.forEach((f, i) => {
      const o = old?.frames?.[i];
      const right = o
        ? `<img alt="approved ${i}" src="${dataUri(join(appr, s, o.png))}">`
        : `<span class="m">none</span>`;
      parts.push(
        `<tr><td>${i}</td><td><img alt="candidate ${i}" src="${dataUri(join(cand, s, f.png))}"></td><td>${right}</td></tr>`,
      );
    });
    parts.push("</table>");
  }
  parts.push("</body></html>");
  const out = join(cand, "review.html");
  writeFileSync(out, parts.join("\n"));
  return out;
}
