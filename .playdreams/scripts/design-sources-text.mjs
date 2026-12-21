// design-sources-text — the pure text half of design-sources.mjs: query matching, markdown
// sections, citations, spec-vs-teardown divergence (I284) and Godot scene node lists. No I/O.
import { posix } from "node:path";
import { escapesDir } from "./lib/win-cmd.mjs";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Lower-case alphanumeric tokens of a query ("Shop Screen" -> ["shop","screen"]). */
export const queryTokens = (q) =>
  String(q)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Regex matching the query as a phrase with any space/_/- separators, case-insensitive. */
export function queryRegex(q) {
  const t = queryTokens(q);
  return new RegExp(t.map(escapeRe).join("[\\s_\\-]*"), "i");
}

/** Does a path's basename name the query (every token present, any order)? */
export function nameMatches(path, q) {
  const base = posix.basename(String(path).replaceAll("\\", "/")).toLowerCase();
  const t = queryTokens(q);
  return t.length > 0 && t.every((tok) => base.includes(tok));
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** Every markdown heading: { level, heading, line } (line is 1-based). Skips fenced code. */
export function headings(md) {
  const out = [];
  let fence = false;
  String(md)
    .split(/\r?\n/)
    .forEach((l, i) => {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      const m = !fence && l.match(HEADING);
      if (m) out.push({ level: m[1].length, heading: m[2], line: i + 1 });
    });
  return out;
}

/**
 * The DEEPEST-NESTED section whose heading matches the query: { heading, line, body }.
 * The body runs to the next heading of the same or a higher level. Null when none matches.
 */
export function sectionFor(md, q) {
  const re = queryRegex(q);
  const hs = headings(md);
  const hits = hs.filter((h) => re.test(h.heading));
  if (!hits.length) return null;
  const h = hits.reduce((a, b) => (b.level >= a.level ? b : a));
  const next = hs.find((x) => x.line > h.line && x.level <= h.level);
  const lines = String(md).split(/\r?\n/);
  const body = lines.slice(h.line, next ? next.line - 1 : lines.length).join("\n");
  return { heading: h.heading, line: h.line, body };
}

/** The items a section states: bullet / numbered lines, else non-empty prose lines. */
export function sectionItems(section) {
  const lines = String(section?.body ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const bullets = lines.filter((l) => /^([-*+]|\d+[.)])\s+/.test(l));
  return (bullets.length ? bullets : lines).map((l) => l.replace(/^([-*+]|\d+[.)])\s+/, ""));
}

const STOP = new Set(["the", "and", "for", "with", "into", "from", "that", "this", "are", "its"]);
const words = (s) =>
  String(s)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));

// An item is covered by the other section when at least half its significant words appear there.
const covered = (item, vocab) => {
  const w = words(item);
  return w.length === 0 || w.filter((x) => vocab.has(x)).length / w.length >= 0.5;
};

/** Items one section states that the other does not: { onlyInSpec, onlyInTeardown }. */
export function divergence(specSection, teardownSection) {
  const a = sectionItems(specSection);
  const b = sectionItems(teardownSection);
  const va = new Set(a.flatMap(words));
  const vb = new Set(b.flatMap(words));
  return {
    onlyInSpec: a.filter((i) => !covered(i, vb)),
    onlyInTeardown: b.filter((i) => !covered(i, va)),
  };
}

/** Does a spec declare itself decided (Status: decided / approved / final, any case)? */
export const isDecided = (md) =>
  /^\s*(?:\*\*)?status(?:\*\*)?\s*:\s*\**\s*(decided|approved|final|locked)\b/im.test(String(md));

/**
 * Repo-relative .md paths a document cites (markdown links, backticked or bare paths).
 * `docs/...` is root-relative; anything else resolves against the citing file's directory.
 */
export function citedDocs(md, fromPath) {
  const out = new Set();
  const re = /(?:\]\(|`|\s|^)((?:\.{1,2}\/)?[\w./-]+\.md)\b/gm;
  for (const m of String(md).matchAll(re)) {
    const p = m[1];
    const rel = p.startsWith("docs/") ? p : posix.join(posix.dirname(fromPath), p);
    const norm = posix.normalize(rel);
    if (!escapesDir(norm, posix) && norm !== fromPath) out.add(norm);
  }
  return [...out];
}

/** Is a path a research / teardown / reference document? */
export const isResearchPath = (p) => /(^|\/)(research|teardowns?|reference)(\/|[-_.])/i.test(p);

/** Godot .tscn node list: [{ name, type, path }] with paths relative to the scene root ("."). */
export function sceneNodes(tscn) {
  const out = [];
  const re = /^\[node\s+([^\]]*)\]/gm;
  for (const m of String(tscn).matchAll(re)) {
    const attr = (k) => m[1].match(new RegExp(`\\b${k}="([^"]*)"`))?.[1];
    const name = attr("name") ?? "";
    const parent = attr("parent");
    const type = attr("type") ?? (attr("instance") ? "instance" : "");
    const path = parent === undefined ? "." : parent === "." ? name : `${parent}/${name}`;
    out.push({ name, type, path });
  }
  return out;
}

/** Node paths at or under any node whose name contains "hud" (case-insensitive). */
export const hudNodes = (nodes) =>
  nodes
    .filter((n) => n.path !== "." && n.path.split("/").some((seg) => /hud/i.test(seg)))
    .map((n) => n.path);

/** Every figma.com URL in a text. */
export const figmaUrls = (text) => [
  ...new Set(String(text).match(/https?:\/\/(?:www\.)?figma\.com\/[^\s"'<>)\]]+/g) ?? []),
];
