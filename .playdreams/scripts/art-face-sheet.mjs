#!/usr/bin/env node
// Compose the naming sheet a HUMAN signs: every slot in an identity manifest shown as the crop it
// came from, the file the build now loads, the claimed identity and the citation behind it.
//
//   node .playdreams/scripts/art-face-sheet.mjs --identity <identity.json> --assets <dir> \
//        --out <sheet.html> [--crops <dir>] [--title "..."]
//
// WHY THIS IS A COMMITTED SCRIPT, not a one-off. Naming a thumbnail to a real-world identity is the
// one step in the art pipeline that cannot be automated — no available check distinguishes a correct
// naming from a consistently-cited WRONG one. The sheet is therefore load-bearing, and a review
// artifact produced by a script that exists nowhere is the exact defect this remediation is about.
//
// IT IS AN APPROVAL ARTIFACT, NEVER A TEST. It renders the claim and the evidence side by side and
// stops there. The stamp is `identity-approval.json` (approver, date, manifest sha256), and
// art-crop-audit.mjs --manifest refuses to pass without one — a manifest edited after signing
// changes the hash and the stamp reads STALE.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SUIT_LABEL = {
  DOTS: "Dots",
  BAMBOO: "Bamboo",
  CHARACTERS: "Characters",
  WIND: "Wind",
  DRAGON: "Dragon",
  SEASON: "Season",
  FLOWER: "Flower",
};

export const esc = (s) =>
  String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const uri = (p) => `data:image/png;base64,${readFileSync(p).toString("base64")}`;

/** The one-line evidence behind a slot's claim — board citation, tray fallback, or nothing. */
export function citation(f) {
  if (f.board)
    return (
      `${f.board.clip} frame ${f.board.frame} @ ${f.board.rect.x},${f.board.rect.y} ` +
      `${f.board.rect.w}x${f.board.rect.h} · cluster ${f.board.cluster}` +
      (f.board.instances ? ` (${f.board.instances} instances)` : "")
    );
  if (f.tray) return `tray census cell ${f.tray.cell} — no board-scale representative`;
  return "never filmed";
}

export function tallies(faces) {
  return {
    slots: faces.length,
    extracted: faces.filter((f) => f.rung === "extract").length,
    drawn: faces.filter((f) => f.rung === "procedural").length,
    unfilmed: faces.filter((f) => f.identity === "unknown-unfilmed").length,
    crossChecked: faces.filter((f) => f.board && f.tray).length,
  };
}

const STYLE = `
 body{font:14px/1.4 system-ui,Segoe UI,sans-serif;margin:24px;color:#1d2a24;background:#f7f8f5}
 h1{font-size:20px;margin:0 0 4px}
 .lede{max-width:60em;color:#41564b}
 .stats{margin:16px 0;padding:10px 14px;background:#fff;border:1px solid #d7e0d9;border-radius:8px;display:inline-block}
 table{border-collapse:collapse;margin-top:16px;background:#fff;border:1px solid #d7e0d9}
 th,td{border-bottom:1px solid #e6ece8;padding:8px 10px;vertical-align:middle;text-align:left}
 th{background:#eef3ef;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
 .idx{font-variant-numeric:tabular-nums;color:#6b7c73;width:3em}
 .tile{width:84px;height:102px;background:#f6f4ec;border-radius:8px;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 2px rgba(0,0,0,.18)}
 .tile img{max-width:100%;max-height:100%;display:block;border-radius:8px}
 .nocrop{font-size:11px;color:#9aa8a0}
 .cap{font-size:10px;color:#8a978f;text-align:center;margin-top:3px}
 .glyph{font-size:26px;line-height:1.1}
 .sub{font-size:11px;color:#68786f;margin-top:2px}
 .tag{display:inline-block;font-size:10px;padding:2px 6px;border-radius:10px;text-transform:uppercase;letter-spacing:.04em}
 .ex{background:#dcece0;color:#25543a}.dr{background:#e6e2f2;color:#3e3170}
 .ob{background:#dfeaf5;color:#1d4468}.un{background:#f6e6d8;color:#7a4415}
 .ok{width:3em;text-align:center}
 code{background:#eef3ef;padding:1px 5px;border-radius:4px;font-size:12px}
 @media (prefers-color-scheme: dark){
  body{background:#111614;color:#e6ece8}.stats,table{background:#19201d;border-color:#2a3531}
  th{background:#202a26}th,td{border-color:#26312d}.sub,.cap{color:#95a49b}code{background:#202a26}
 }`;

export function buildSheet({ manifest, sha, assetsDir, cropsDir, title }) {
  const t = tallies(manifest.faces);
  const rows = manifest.faces.map((f) => {
    const facePath = join(assetsDir, `${manifest.family}_${String(f.index).padStart(2, "0")}.png`);
    const cropPath =
      cropsDir && f.rep !== undefined
        ? join(cropsDir, `face_${String(f.rep).padStart(2, "0")}.png`)
        : null;
    const crop =
      cropPath && existsSync(cropPath)
        ? `<img src="${uri(cropPath)}">`
        : `<div class="nocrop">no crop</div>`;
    return `<tr>
  <td class="idx">${f.index}</td>
  <td><div class="tile">${crop}</div><div class="cap">source</div></td>
  <td><div class="tile"><img src="${uri(facePath)}"></div><div class="cap">shipped</div></td>
  <td><div class="glyph">${esc(f.glyph)}</div><div class="sub">${SUIT_LABEL[f.suit] ?? esc(f.suit)} ${f.value} · slot ${f.index}</div></td>
  <td>${f.rung === "extract" ? '<span class="tag ex">extracted</span>' : '<span class="tag dr">drawn</span>'} ${f.identity === "unknown-unfilmed" ? '<span class="tag un">unknown-unfilmed</span>' : '<span class="tag ob">observed</span>'}<div class="sub">${esc(citation(f))}</div>${f.tray ? `<div class="sub">tray census ${esc(f.tray.cell)} reads <b>${esc(f.tray.reads)}</b></div>` : ""}</td>
  <td class="ok"><input type="checkbox"></td>
</tr>`;
  });
  return `<!doctype html>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>${STYLE}</style>
<h1>${esc(title)}</h1>
<p class="lede">One row per slot <code>0-${t.slots - 1}</code>. <b>Source</b> is the raw crop the sweep
cited; <b>shipped</b> is the file the build now loads for that slot. The claim being approved is that
the shipped face IS the named identity. A face can be clean, uniquely cited and still be the wrong
glyph — that is the only thing this sheet is for. Nothing here is a test.</p>
<div class="stats">
 <b>${t.slots}</b> slots · <b>${t.extracted}</b> extracted from footage · <b>${t.drawn}</b> drawn ·
 <b>${t.unfilmed}</b> never filmed (<code>unknown-unfilmed</code>) ·
 <b>${t.crossChecked}</b> corroborated by a second observation<br>
 manifest sha256 <code>${sha}</code>
</div>
<p class="lede"><b>To approve:</b> write <code>identity-approval.json</code> beside the manifest with
<code>{"approver": "...", "date": "YYYY-MM-DD", "manifestSha256": "${sha}"}</code>. Changing any row
changes the hash and the stamp goes stale — deliberately.</p>
<table>
 <tr><th>slot</th><th>source</th><th>shipped</th><th>claimed identity</th><th>rung &amp; citation</th><th>ok?</th></tr>
${rows.join("\n")}
</table>
`;
}

export function parseArgs(argv) {
  const o = {
    identity: null,
    assets: null,
    out: null,
    crops: null,
    title: "Tile-face identity — naming sheet for approval",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  for (const need of ["identity", "assets", "out"])
    if (!o[need]) throw new Error(`--${need} is required`);
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  const raw = readFileSync(o.identity);
  const manifest = JSON.parse(raw.toString("utf8"));
  const sha = createHash("sha256").update(raw).digest("hex");
  const html = buildSheet({
    manifest,
    sha,
    assetsDir: o.assets,
    cropsDir: o.crops,
    title: o.title,
  });
  mkdirSync(dirname(o.out), { recursive: true });
  writeFileSync(o.out, html);
  log(`wrote ${o.out} (${Math.round(html.length / 1024)} KB) · manifest sha256 ${sha}`);
  return { path: o.out, sha256: sha, ...tallies(manifest.faces) };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-face-sheet.mjs");
if (invokedDirectly) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-face-sheet: ${err.message}\n`);
    process.exit(1);
  }
}
