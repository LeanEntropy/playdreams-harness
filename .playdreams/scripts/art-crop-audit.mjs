#!/usr/bin/env node
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
// Audit an extracted art family for pixels that belong to a DIFFERENT slot, and audit the
// identity and role bindings that a pixel check cannot see.
//
//   node .playdreams/scripts/art-crop-audit.mjs --family tile-face-symbol --dir <dir> [--json <out>]
//   node .playdreams/scripts/art-crop-audit.mjs --manifest <identity.json> [--json <out>]
//   node .playdreams/scripts/art-crop-audit.mjs --bindings <icon-role-bindings.json> [--json <out>]
//
// WHY. The first proof build shipped 42 tile faces of which 39 held pixels belonging to another
// slot and 30 shared one ink bbox at exactly 77x84 — a fixed inner rectangle, which is the
// signature of a crop that framed the CELL rather than the glyph (2026-08-09 visual-comparison
// report, §C.1). `art-wired.mjs` passed all 42 because it only asks whether a real, non-flat file
// reaches the slot (§C.3). That question is worth asking and it is not this one.
//
// EACH MODE FIRES ON A FROZEN BAD FIXTURE. A check never seen to fail is not a check, so the
// sibling `node --test` runs both modes over the frozen `remediation-2026-08-09` corpus and pins
// the numbers: --family reports 39 of 42 over 2% with a modal ink bbox of 77x84 shared by 30 of
// 42, and --bindings reports 2 double-bound textures with hint_pressed emitted by 2 controls
// (pause_pressed by 3).
//
// THE FOREIGN CLASSES ARE OTHER SLOTS, NOT A COLOUR BLOCKLIST. Each one is the measured signature
// of a specific declared slot that a face crop can swallow, and each is written so no OBSERVED
// glyph ink falls inside it — verified against all 26 faces this project extracts from footage,
// which include navy kanji, a red 中, a green 發, a gold 菊, pink blossoms, an orange 秋 and a
// desaturated blue-grey dots ring. Thresholds are calibrated on ONE corpus (this build) and carry
// their citation so re-tuning on a second game is visible rather than silent.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { smoothnessVerdict } from "./art-smoothness.mjs";
import { decodePng } from "./png-codec.mjs";

export const FOREIGN_MAX = 0.02; // of opaque pixels                    plan §4 check 1
export const BBOX_MODE_MAX = 0.5; // of the family                      plan §4 check 1
export const OPAQUE_MIN_ALPHA = 250; // "opaque pixels", literally

export const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// slot -> the test that says "this pixel is that slot's, not the glyph's".
export const FOREIGN_CLASSES = [
  {
    id: "tile-body",
    why: "the cream tile face the glyph is printed on — Body is its own Sprite2D with its own texture",
    test: (_r, _g, _b, mx, mn) => mn >= 180 && mx - mn <= 40,
  },
  {
    id: "drop-shadow",
    why: "the neutral drop shadow and the median hole-fill; no observed ink is this desaturated above mid grey",
    test: (r, g, b, mx, mn) => mx - mn <= 20 && lum(r, g, b) >= 90,
  },
  {
    id: "backdrop-green",
    why: "the board backdrop and the tile's green side rim; 發's ink green and the lotus leaf both sit above this luminance",
    test: (r, g, b, mx) => g === mx && g - Math.max(r, b) >= 8 && lum(r, g, b) <= 100,
  },
  {
    id: "button-disc",
    why: "the warm brown bottom-bar disc; separated from a red 中 and an orange 秋 by requiring g to sit between r and b rather than next to b",
    test: (r, g, b, mx) => r === mx && r - g >= 16 && r - g < 1.5 * (g - b) && lum(r, g, b) <= 130,
  },
];

/** The slot a pixel belongs to, or null when it is glyph ink. */
export function classifyPixel(r, g, b) {
  const mx = Math.max(r, g, b),
    mn = Math.min(r, g, b);
  for (const c of FOREIGN_CLASSES) if (c.test(r, g, b, mx, mn)) return c.id;
  return null;
}

/** Foreign fraction over opaque pixels, plus the ink bbox of everything non-transparent. */
export function auditImage(png) {
  const { width: w, height: h, data } = png;
  let opaque = 0;
  const by = new Map();
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -1,
    y1 = -1;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4,
      a = data[o + 3];
    if (a > 0) {
      const x = i % w,
        y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (a < OPAQUE_MIN_ALPHA) continue;
    opaque += 1;
    const slot = classifyPixel(data[o], data[o + 1], data[o + 2]);
    if (slot) by.set(slot, (by.get(slot) ?? 0) + 1);
  }
  let foreign = 0;
  for (const n of by.values()) foreign += n;
  return {
    opaque,
    foreign,
    foreignFrac: opaque ? foreign / opaque : 0,
    bySlot: Object.fromEntries([...by].sort((a, b) => b[1] - a[1])),
    inkBbox: x1 < 0 ? "0x0" : `${x1 - x0 + 1}x${y1 - y0 + 1}`,
  };
}

/**
 * A FAMILY IS A FILENAME PREFIX, so the audit can point at a project's whole art directory and
 * still measure one slot family. Passing no family audits every PNG in the directory.
 */
export function familyAudit(dir, family = null) {
  const files = readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png") && (!family || f.startsWith(family)))
    .sort();
  if (!files.length) throw new Error(`no ${family ?? ""} PNG in ${dir}`);
  const rows = files.map((file) => ({
    file,
    ...auditImage(decodePng(readFileSync(join(dir, file)))),
  }));
  const modes = new Map();
  for (const r of rows) modes.set(r.inkBbox, (modes.get(r.inkBbox) ?? 0) + 1);
  const [bbox, n] = [...modes].sort((a, b) => b[1] - a[1])[0];
  return {
    dir,
    files: rows.length,
    over: rows.filter((r) => r.foreignFrac > FOREIGN_MAX),
    bboxMode: { bbox, count: n, share: n / rows.length, distinct: modes.size },
    rows,
  };
}

/**
 * The other question about a family: is each file as textured as the reference, or has something
 * flattened it? A full-screen plate whose unexposed regions were filled with one colour passes
 * every check that only asks "is this a real, non-flat PNG" — it IS real, and it is non-flat
 * overall. The flatness is local, so the check is local. Metric and band: art-smoothness.mjs.
 */
export function smoothnessAudit(dir, family) {
  const files = readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png") && (!family || f.startsWith(family)))
    .sort();
  if (!files.length) throw new Error(`no ${family ?? ""} PNG in ${dir}`);
  const rows = files.map((file) => ({
    file,
    ...smoothnessVerdict(decodePng(readFileSync(join(dir, file)))),
  }));
  return { dir, files: rows.length, rows, failing: rows.filter((r) => r.ok === false) };
}

// --- identity manifest ---------------------------------------------------------------------
// Completeness is NOT identity. A face can be clean, populated and uniquely cited and still be the
// wrong glyph, so this mode checks the two things a pixel audit cannot: that every slot names a
// source, and that where the tray census and the board sweep both saw an identity they READ THE
// SAME GLYPH. Disagreement is a hard failure, never a tiebreak. The last mile — naming a thumbnail
// to a standard mahjong identity — ends in a human stamp, and this reports its absence as PENDING
// rather than passing over it.
export function manifestAudit(path) {
  const m = JSON.parse(readFileSync(path, "utf8"));
  const problems = [];
  const seen = new Map();
  for (const f of m.faces ?? []) {
    if (seen.has(f.index)) problems.push(`index ${f.index} appears twice`);
    seen.set(f.index, f);
  }
  const expected = m.slotCount ?? 42;
  for (let i = 0; i < expected; i++) if (!seen.has(i)) problems.push(`index ${i} is missing`);
  const clusters = new Map(),
    trayCells = new Map();
  let observed = 0,
    unfilmed = 0,
    researched = 0,
    crossChecked = 0;
  for (const f of seen.values()) {
    const cited = f.board?.cluster !== undefined || f.tray?.cell !== undefined;
    // THREE identity channels, and the third is not a weaker second. `observed` = seen in the
    // footage. `research` = taken from DOMAIN KNOWLEDGE (the standard set, a genre convention) —
    // a legitimate source, and the only one the next project will have besides the video, so it
    // gets a name of its own instead of hiding inside `unknown-unfilmed`. It is a claim about the
    // world, so it must cite its `basis`. `unknown-unfilmed` = never filmed and not claimed.
    if (f.identity === "research") {
      if (String(f.basis ?? "").trim()) researched += 1;
      else
        problems.push(
          `index ${f.index} claims identity "research" with no basis — an uncited research claim is an invention`,
        );
    } else if (f.identity === "unknown-unfilmed") unfilmed += 1;
    else if (cited) observed += 1;
    else problems.push(`index ${f.index} carries neither a citation nor research/unknown-unfilmed`);
    if (f.board?.cluster !== undefined) {
      const k = `${f.board.run ?? "sweep"}#${f.board.cluster}`;
      if (clusters.has(k))
        problems.push(`indices ${clusters.get(k)} and ${f.index} both cite cluster ${k}`);
      clusters.set(k, f.index);
    }
    if (f.tray?.cell !== undefined) {
      if (trayCells.has(f.tray.cell))
        problems.push(
          `indices ${trayCells.get(f.tray.cell)} and ${f.index} both cite tray cell ${f.tray.cell}`,
        );
      trayCells.set(f.tray.cell, f.index);
    }
    for (const [chan, obs] of [
      ["board", f.board],
      ["tray", f.tray],
    ]) {
      if (obs?.reads !== undefined && obs.reads !== f.glyph)
        problems.push(
          `index ${f.index}: the ${chan} channel reads "${obs.reads}" but the row claims "${f.glyph}"`,
        );
    }
    if (f.board?.reads !== undefined && f.tray?.reads !== undefined) {
      crossChecked += 1;
      if (f.board.reads !== f.tray.reads)
        problems.push(
          `index ${f.index}: TRAY/BOARD DISAGREEMENT — tray "${f.tray.reads}" vs board "${f.board.reads}"`,
        );
    }
  }
  const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
  const approvalPath = m.approval ?? join(dirname(path), "identity-approval.json");
  let approval = { status: "PENDING APPROVAL", detail: `no ${approvalPath}` };
  if (existsSync(approvalPath)) {
    const a = JSON.parse(readFileSync(approvalPath, "utf8"));
    approval =
      a.manifestSha256 === sha
        ? { status: "SIGNED", by: a.approver, date: a.date }
        : {
            status: "STALE",
            detail: `signed sha ${a.manifestSha256?.slice(0, 12)} != manifest ${sha.slice(0, 12)}`,
          };
  }
  return {
    path,
    sha256: sha,
    slots: seen.size,
    observed,
    researched,
    unfilmed,
    crossChecked,
    approval,
    problems,
  };
}

// --- role bindings -------------------------------------------------------------------------
export function bindingsAudit(path) {
  const m = JSON.parse(readFileSync(path, "utf8"));
  const byTexture = new Map(),
    bySignal = new Map();
  for (const r of m.roles ?? []) {
    if (r.iconTexture)
      byTexture.set(r.iconTexture, [...(byTexture.get(r.iconTexture) ?? []), r.role]);
    if (r.emits) bySignal.set(r.emits, [...(bySignal.get(r.emits) ?? []), r.role]);
  }
  const doubleBound = [...byTexture].filter(([, rs]) => rs.length > 1);
  const sharedSignals = [...bySignal].filter(([, rs]) => rs.length > 1);
  const placeholders = (m.roles ?? []).filter((r) => ["-", "--", "0?"].includes(r.badgeLabel));
  return {
    path,
    roles: (m.roles ?? []).length,
    distinctTextures: byTexture.size,
    doubleBound,
    sharedSignals,
    placeholders: placeholders.map((r) => r.role),
    problems: [
      ...doubleBound.map(
        ([t, rs]) => `texture ${t} is bound to ${rs.length} roles: ${rs.join(", ")}`,
      ),
      ...sharedSignals.map(
        ([s, rs]) => `signal ${s} is emitted by ${rs.length} controls: ${rs.join(", ")}`,
      ),
      ...placeholders.map((r) => `role ${r.role} renders the placeholder badge "${r.badgeLabel}"`),
    ],
  };
}

const BOOL_FLAGS = new Set(["smoothness"]);

export function parseArgs(argv) {
  const o = {
    family: null,
    dir: null,
    manifest: null,
    bindings: null,
    json: null,
    smoothness: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    if (BOOL_FLAGS.has(flag)) {
      o[flag] = inline === undefined ? true : inline !== "false";
      continue;
    }
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  if (o.smoothness && !o.family) throw new Error("--smoothness belongs to --family");
  const modes = [o.family, o.manifest, o.bindings].filter(Boolean).length;
  if (modes !== 1) throw new Error("pass exactly one of --family, --manifest, --bindings");
  if (o.family && !o.dir) throw new Error("--family needs --dir");
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  let result, ok;
  if (o.family && o.smoothness) {
    const a = smoothnessAudit(o.dir, o.family);
    result = { mode: "smoothness", family: o.family, ...a };
    ok = a.failing.length === 0;
    log(`family ${o.family}: ${a.files} file(s) in ${a.dir} — local detail vs the reference band`);
    for (const r of a.rows) {
      if (r.tooSmall) {
        log(`  ${r.file}  SKIPPED — ${r.reason}`);
        continue;
      }
      log(
        `  ${r.file}  ${r.ok ? "IN BAND" : "OUT OF BAND"}  patches ${r.count}  min ${r.min.toFixed(2)}  ` +
          `p25 ${r.p25.toFixed(2)}  median ${r.median.toFixed(2)}  max ${r.max.toFixed(2)}  ` +
          `[floor ${r.floor}, ceiling ${r.ceiling}] — ${r.reason}`,
      );
    }
  } else if (o.family) {
    const a = familyAudit(o.dir, o.family);
    result = { mode: "family", family: o.family, ...a };
    ok = a.over.length === 0 && a.bboxMode.share <= BBOX_MODE_MAX;
    log(`family ${o.family}: ${a.files} files in ${a.dir}`);
    log(`  files over ${(FOREIGN_MAX * 100).toFixed(0)}% foreign-slot pixels: ${a.over.length}`);
    for (const r of a.over)
      log(`    ${r.file}  ${(r.foreignFrac * 100).toFixed(1)}%  ${JSON.stringify(r.bySlot)}`);
    log(
      `  ink-bbox mode: ${a.bboxMode.bbox} shared by ${a.bboxMode.count} of ${a.files} (${(a.bboxMode.share * 100).toFixed(0)}%), ${a.bboxMode.distinct} distinct`,
    );
  } else if (o.manifest) {
    const a = manifestAudit(o.manifest);
    result = { mode: "manifest", ...a };
    // The approval stamp is PART of this check (plan §4 check 2). Naming a thumbnail to a standard
    // mahjong identity is the one genuinely non-automatable step, so an unsigned manifest is not a
    // pass however consistent it is — the internal checks and the stamp are reported separately so
    // "the rows are sound, the human has not signed" is visible rather than collapsed into FAIL.
    ok = a.problems.length === 0 && a.approval.status === "SIGNED";
    log(`identity manifest ${a.path}`);
    log(
      `  slots ${a.slots} | observed ${a.observed} | research ${a.researched} | unknown-unfilmed ${a.unfilmed} | tray/board cross-checked ${a.crossChecked}`,
    );
    log(`  internal checks: ${a.problems.length === 0 ? "PASS" : `FAIL (${a.problems.length})`}`);
    log(
      `  approval: ${a.approval.status}${a.approval.by ? ` by ${a.approval.by} on ${a.approval.date}` : ""}${a.approval.detail ? ` (${a.approval.detail})` : ""}`,
    );
    for (const p of a.problems) log(`    ${p}`);
  } else {
    const a = bindingsAudit(o.bindings);
    result = { mode: "bindings", ...a };
    ok = a.problems.length === 0;
    log(`role bindings ${a.path}: ${a.roles} roles, ${a.distinctTextures} distinct textures`);
    log(`  double-bound textures: ${a.doubleBound.length}`);
    for (const [s, rs] of a.sharedSignals)
      log(`  signal ${s}: ${rs.length} controls (${rs.join(", ")})`);
    for (const p of a.problems) log(`    ${p}`);
  }
  log(ok ? "art-crop-audit: PASS" : "art-crop-audit: FAIL");
  if (o.json) writeFileSync(o.json, `${JSON.stringify({ ok, ...result }, null, 1)}\n`);
  return { ok, result };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("art-crop-audit.mjs");
if (invokedDirectly) {
  try {
    const { ok } = run(process.argv.slice(2));
    process.exit(ok ? 0 : 1);
  } catch (err) {
    process.stderr.write(`art-crop-audit: ${err.message}\n`);
    process.exit(2);
  }
}
