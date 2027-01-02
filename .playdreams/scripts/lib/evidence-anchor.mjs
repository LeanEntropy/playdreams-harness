// ANCHORED EVIDENCE — a numbered design-log entry (`DL-<n>`) or a markdown heading
// (`<path>#<heading>`: a log's dated heading, a staged doc's section), located on disk. Shared by
// lesson-evidence.mjs (a lesson candidate's evidence) and the field-knowledge nomination writer,
// which turns a located anchor into a TYPED FACT — relative ref + content hash, never the text.
// Throws a plain Error naming what is missing; the caller adds the accepted shapes.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ART_LOG, DESIGN_LOG, GROWTH_LOG, RELOCATED_FILES } from "../paths.mjs";

/** The persona learning logs (Civi's design log incl. its legacy home, Jen's art log, Dani's growth log). */
export const LOG_PATHS = [DESIGN_LOG, RELOCATED_FILES[DESIGN_LOG], ART_LOG, GROWTH_LOG];
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const DL_RE = /^DL-0*(\d{1,5})$/i;

export const anchorSlug = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");

/** sha256 (16 hex) of BOM-stripped, LF-normalized, trimmed text. */
export const contentHash = (s) =>
  createHash("sha256")
    .update(
      String(s ?? "")
        .replace(/^﻿/, "")
        .replace(/\r\n?/g, "\n")
        .trim(),
    )
    .digest("hex")
    .slice(0, 16);

/** Markdown headings with their 1-based line span (to the next heading of the same or higher level). */
export function headingSections(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const heads = [];
  let fenced = false;
  lines.forEach((l, i) => {
    if (/^\s*(?:```|~~~)/.test(l)) fenced = !fenced;
    const m = fenced ? null : HEADING.exec(l);
    if (m) heads.push({ level: m[1].length, title: m[2].trim(), start: i + 1 });
  });
  return heads.map((h, k) => {
    const next = heads.slice(k + 1).find((o) => o.level <= h.level);
    const end = next ? next.start - 1 : lines.length;
    return { ...h, end, text: lines.slice(h.start - 1, end).join("\n") };
  });
}

/** `path` as a root-relative, forward-slash path to an existing file — or throws. */
export function relFile(root, path, fsLike = nodeFs) {
  const p = String(path ?? "").trim();
  if (isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("~"))
    throw new Error("the path must be relative to the project root");
  const rel = relative(resolve(root), resolve(root, p)).replace(/\\/g, "/");
  if (!rel || rel === ".." || rel.startsWith("../"))
    throw new Error("the path must stay under the project root");
  if (!fsLike.existsSync(join(root, rel)))
    throw new Error(`${rel} does not exist under the project root`);
  return rel;
}

/** A design-log heading's entry number: `DL-14` in the title, else its leading number. */
export function entryNumber(title) {
  const dl = /\bDL-0*(\d+)\b/i.exec(title);
  if (dl) return Number(dl[1]);
  const lead = /^0*(\d+)(?=[.):\s–—-]|$)/.exec(title);
  return lead ? Number(lead[1]) : null;
}

/**
 * Locate `DL-<n>` or `<path>#<heading>`: `{ rel, anchor, section }`, or null when `item` has neither
 * shape. Throws when it has one but names nothing there, or matches more than one heading. A heading
 * matches on its anchor slug, else on a case-insensitive prefix (`art-log.md#2026-08-01` finds
 * `## 2026-08-01 — …`). `anchor` is the slug of what was ASKED for — the ref carries no more text.
 */
export function locateAnchor(root, item, fsLike = nodeFs) {
  const s = String(item ?? "").trim();
  const dl = DL_RE.exec(s);
  if (dl) {
    const n = Number(dl[1]);
    for (const rel of [DESIGN_LOG, RELOCATED_FILES[DESIGN_LOG]]) {
      if (!fsLike.existsSync(join(root, rel))) continue;
      const text = fsLike.readFileSync(join(root, rel), "utf8");
      const hits = headingSections(text).filter((h) => entryNumber(h.title) === n);
      if (hits.length > 1) throw new Error(`${rel} has ${hits.length} entries numbered ${n}`);
      if (hits.length === 1) return { rel, anchor: `DL-${n}`, section: hits[0] };
    }
    throw new Error(`no design-log entry numbered ${n}`);
  }
  const m = /^([^#\s][^#]*)#([^#].*)$/.exec(s);
  if (!m || /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
  const rel = relFile(root, m[1], fsLike);
  const want = m[2].trim();
  const sections = headingSections(fsLike.readFileSync(join(root, rel), "utf8"));
  const exact = sections.filter((h) => anchorSlug(h.title) === anchorSlug(want));
  const hits = exact.length
    ? exact
    : sections.filter((h) => h.title.toLowerCase().startsWith(want.toLowerCase()));
  if (!hits.length) throw new Error(`no heading "${want}" in ${rel}`);
  if (hits.length > 1)
    throw new Error(`"${want}" matches ${hits.length} headings in ${rel} — be more specific`);
  return { rel, anchor: anchorSlug(want), section: hits[0] };
}
