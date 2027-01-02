#!/usr/bin/env node
// Compose the paired review sheet a HUMAN signs for a full-screen plate: the candidate beside the
// frozen asset it replaces, beside the source frame it was cut from, beside the before/after
// captures — with the measured detail profile under each.
//
//   node .playdreams/scripts/art-plate-review.mjs --asset <new.png> --frozen <old.png> \
//        --out <sheet.html> [--source <frame.png>] [--band <x,y,w,h>] \
//        [--before <cap.png>] [--after <cap.png>] [--title "..."]
//
// WHY A HUMAN SIGNS. The smoothness assertion catches the MEDIAN-FILL signature — regions flat by
// construction — and nothing else. A ghost at a different scale, a partial ghost, a soft remnant
// and a hole-fill seam all pass it. There is no working ghost detector here and none is claimed;
// the approval artifact is the real control, and it is only as good as the approver. So this sheet
// renders the claim and the evidence at a size a person can actually judge, and stops.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { smoothnessVerdict } from "./art-smoothness.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const uri = (buf) => `data:image/png;base64,${buf.toString("base64")}`;

/** Draw a hollow rectangle onto a decoded PNG, so the sheet can show WHICH band was taken. */
export function markBand(png, { x, y, w, h }, colour = [255, 90, 200], thickness = 3) {
  const out = { width: png.width, height: png.height, data: Uint8Array.from(png.data) };
  const put = (px, py) => {
    if (px < 0 || py < 0 || px >= out.width || py >= out.height) return;
    const o = (py * out.width + px) * 4;
    out.data[o] = colour[0];
    out.data[o + 1] = colour[1];
    out.data[o + 2] = colour[2];
    out.data[o + 3] = 255;
  };
  for (let t = 0; t < thickness; t++) {
    for (let px = x; px < x + w; px++) {
      put(px, y + t);
      put(px, y + h - 1 - t);
    }
    for (let py = y; py < y + h; py++) {
      put(x + t, py);
      put(x + w - 1 - t, py);
    }
  }
  return out;
}

export function parseBand(s) {
  const m = /^(\d+),(\d+),(\d+),(\d+)$/.exec(s ?? "");
  if (!m) throw new Error(`--band wants x,y,w,h — got "${s}"`);
  return { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
}

/** One measured column of the sheet. `verdict` is null for images that are not plates. */
export function panel(label, note, buf, { measure = false } = {}) {
  const png = decodePng(buf);
  const v = measure ? smoothnessVerdict(png) : null;
  return {
    label,
    note,
    uri: uri(buf),
    width: png.width,
    height: png.height,
    sha256: createHash("sha256").update(buf).digest("hex"),
    verdict: v,
  };
}

function verdictHtml(v) {
  if (!v) return "";
  if (v.tooSmall) return `<div class="m skip">not measured — ${esc(v.reason)}</div>`;
  return `<div class="m ${v.ok ? "good" : "bad"}">${v.ok ? "IN BAND" : "OUT OF BAND"}</div>
   <div class="n">${v.count} patches of ${v.patch}px · min <b>${v.min.toFixed(2)}</b> · p25 ${v.p25.toFixed(2)} ·
   median ${v.median.toFixed(2)} · max ${v.max.toFixed(2)}<br>floor ${v.floor} · ceiling ${v.ceiling} —
   ${esc(v.reason)}</div>`;
}

const STYLE = `
 body{font:14px/1.5 system-ui,Segoe UI,sans-serif;margin:24px;color:#1d2a24;background:#f7f8f5}
 h1{font-size:20px;margin:0 0 4px}
 .lede{max-width:62em;color:#41564b}
 .row{display:flex;flex-wrap:wrap;gap:18px;margin-top:20px}
 .card{background:#fff;border:1px solid #d7e0d9;border-radius:10px;padding:12px;max-width:330px}
 .card img{width:100%;height:auto;display:block;border-radius:6px;background:#20272a}
 .lab{font-weight:600;margin-bottom:2px}
 .note{font-size:12px;color:#5d6f66;margin-bottom:8px}
 .m{display:inline-block;font-size:11px;padding:2px 8px;border-radius:10px;margin-top:8px;letter-spacing:.04em}
 .good{background:#dcece0;color:#25543a}.bad{background:#f6dcdc;color:#6d2020}.skip{background:#e9edea;color:#55635c}
 .n{font-size:11px;color:#68786f;margin-top:4px}
 code{background:#eef3ef;padding:1px 5px;border-radius:4px;font-size:12px;word-break:break-all}
 .ask{margin-top:22px;padding:12px 14px;background:#fff;border:1px solid #d7e0d9;border-radius:10px;max-width:62em}
 @media (prefers-color-scheme: dark){
  body{background:#111614;color:#e6ece8}.card,.ask{background:#19201d;border-color:#2a3531}
  .note,.n{color:#95a49b}code{background:#202a26}
 }`;

export function buildSheet({ title, panels, assetSha }) {
  const cards = panels.map(
    (p) => `<div class="card">
   <div class="lab">${esc(p.label)}</div>
   <div class="note">${esc(p.note)} · ${p.width}x${p.height}</div>
   <img src="${p.uri}" alt="${esc(p.label)}">
   ${verdictHtml(p.verdict)}
  </div>`,
  );
  return `<!doctype html>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>${STYLE}</style>
<h1>${esc(title)}</h1>
<p class="lede">The question this sheet asks, and the only one: <b>does the new plate carry a
UI-shaped remnant — a ghost of the tray, the board, the bottom bar or a button disc?</b> The
measurement under each image catches regions that are flat by construction, which is the median-fill
signature and nothing more. A ghost at another scale, a partial ghost or a soft seam passes it. That
is why a person signs.</p>
<div class="row">${cards.join("\n")}</div>
<div class="ask"><b>To approve:</b> write <code>backdrop-approval.json</code> beside the asset with
<code>{"approver": "...", "date": "YYYY-MM-DD", "assetSha256": "${assetSha}"}</code>.
Replacing the asset changes the hash and the stamp goes stale — deliberately.</div>
`;
}

export function parseArgs(argv) {
  const o = {
    asset: null,
    frozen: null,
    out: null,
    source: null,
    band: null,
    before: null,
    after: null,
    // The plate is not always the only thing in the slot family: the engine also draws a corner
    // band over it, and when THAT is what changed, a sheet showing only the plate hides the fix.
    overlay: null,
    "overlay-frozen": null,
    "before-note": "the same build before this change",
    "after-note": "the same build after this change",
    title: "Backdrop plate — review for approval",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  for (const need of ["asset", "frozen", "out"])
    if (!o[need]) throw new Error(`--${need} is required`);
  if (o.band && !o.source) throw new Error("--band needs --source");
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  const assetBuf = readFileSync(o.asset);
  const panels = [
    panel("New plate", "cut from the source frame, no resample and no fill", assetBuf, {
      measure: true,
    }),
    panel(
      "Frozen plate it replaces",
      "temporal quantile with the holes filled by the plate's own median colour",
      readFileSync(o.frozen),
      { measure: true },
    ),
  ];
  if (o.source) {
    const src = decodePng(readFileSync(o.source));
    const marked = o.band ? markBand(src, parseBand(o.band)) : src;
    panels.push(
      panel(
        "Source frame",
        o.band
          ? `the marked band is what was taken (${o.band})`
          : "the frame the plate was cut from",
        encodePng(marked),
      ),
    );
  }
  if (o["overlay-frozen"] && existsSync(o["overlay-frozen"]))
    panels.push(
      panel(
        "Corner band it replaces",
        "drawn at BOTH bottom corners, unflipped",
        readFileSync(o["overlay-frozen"]),
      ),
    );
  if (o.overlay && existsSync(o.overlay))
    panels.push(
      panel(
        "New corner band",
        "derived from the plate, feathered to nothing on all sides",
        readFileSync(o.overlay),
      ),
    );
  if (o.before && existsSync(o.before))
    panels.push(panel("Build BEFORE", o["before-note"], readFileSync(o.before)));
  if (o.after && existsSync(o.after))
    panels.push(panel("Build AFTER", o["after-note"], readFileSync(o.after)));
  const assetSha = createHash("sha256").update(assetBuf).digest("hex");
  const html = buildSheet({ title: o.title, panels, assetSha });
  mkdirSync(dirname(o.out), { recursive: true });
  writeFileSync(o.out, html);
  log(`wrote ${o.out} (${Math.round(html.length / 1024)} KB) · asset sha256 ${assetSha}`);
  return { path: o.out, assetSha256: assetSha, panels: panels.length };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-plate-review.mjs");
if (invokedDirectly) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-plate-review: ${err.message}\n`);
    process.exit(1);
  }
}
