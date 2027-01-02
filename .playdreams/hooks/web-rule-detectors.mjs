// The five PURE detectors behind web-decidable-rules.mjs. Split out so the hook core stays an
// adapter (scope, allowlist, message shaping, the block/warn contract) and the decision logic
// stays independently testable. No I/O except the two deliberate on-disk manifest reads in
// dependencyFindings, which take an injectable fs.
//
// Every content detector expects source that has already been through stripNonCode, so a
// `Date.now()` inside a comment or a doc string is never a finding.
import nodeFs from "node:fs";
import { basename } from "node:path";
import { inHarnessRepo, repoRoot } from "../scripts/paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
export const slash = (p) => String(p ?? "").replaceAll("\\", "/");

// A web source file: inside a `src/` segment, a TS/JS extension, not a test or a declaration.
const WEB_SRC = /(^|\/)src\/.+\.(?:ts|tsx|js|jsx|mts|mjs)$/;
export const isWebSrc = (p) => WEB_SRC.test(p) && !/\.(?:test|spec)\.|\.d\.ts$/.test(p);

// The plan scopes the wall-clock rule to GAMEPLAY code. NOTE: the phaser template puts its
// gameplay in `src/scenes/`, which this scope does NOT cover.
const GAMEPLAY_DIR = /(^|\/)src\/(?:game|systems)\//;

// The harness root must stay at exactly one devDependency; runtime deps are forbidden outright.
export const HARNESS_ALLOWED_DEV_DEPS = ["@biomejs/biome"];

// Names that identify a per-frame entry point. The ONE name-based decision here, and unavoidable:
// cross-module reachability is not decidable from a single Write payload. Advisory-only for it.
const PER_FRAME_ENTRIES = ["update", "render", "tick", "step", "frameSync", "fixedUpdate", "draw"];

// Blank out comments and string/template contents, preserving offsets and line numbers, so every
// downstream regex sees CODE only. Character-by-character; no regex can do this correctly.
export function stripNonCode(src) {
  const keep = (c) => (c === "\n" ? "\n" : " ");
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const two = c + (src[i + 1] ?? "");
    if (two === "//" || two === "/*") {
      const block = two === "/*";
      const end = block ? "*/" : "\n";
      out += "  ";
      i += 2;
      while (i < src.length && src.slice(i, i + end.length) !== end) out += keep(src[i++]);
      if (block) i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      out += c;
      i += 1;
      while (i < src.length && src[i] !== c) {
        const step = src[i] === "\\" ? 2 : 1;
        out += step === 2 ? "  " : keep(src[i]);
        i += step;
      }
      out += i < src.length ? c : "";
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

const lineAt = (src, index) => src.slice(0, index).split("\n").length;

// ── rule 1: wall-clock ────────────────────────────────────────────────────────────────────
const WALL_CLOCK = /\b(?:Date\.now|performance\.now)\s*\(|\bnew\s+Date\s*\(/g;

export function wallClockFindings(path, code) {
  if (!GAMEPLAY_DIR.test(path)) return [];
  const out = [];
  for (const m of code.matchAll(WALL_CLOCK))
    out.push({ line: lineAt(code, m.index), text: m[0].trim() });
  return out;
}

// ── rule 2: per-frame allocation ──────────────────────────────────────────────────────────
// Brace-match the body of every per-frame entry, then look for allocations INSIDE it.
export function perFrameBodies(code) {
  const decl = new RegExp(
    `\\b(${PER_FRAME_ENTRIES.join("|")})\\s*(?:\\([^()]*\\)\\s*(?::[^{;=]*)?|=\\s*\\([^()]*\\)\\s*(?::[^{;=>]*)?=>\\s*)\\{`,
    "g",
  );
  const bodies = [];
  for (const m of code.matchAll(decl)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let i = open; i < code.length && end < 0; i++) {
      if (code[i] === "{") depth += 1;
      else if (code[i] === "}" && --depth === 0) end = i;
    }
    if (end > open) bodies.push({ name: m[1], start: open + 1, body: code.slice(open + 1, end) });
  }
  return bodies;
}

// Expression-position allocations only: `x[i]` is an index, `) {` and `=> {` are blocks, and
// none of them match. `new X(` is the only unambiguous one; the literals are the noisy two.
const ALLOCATIONS = [
  { id: "new", re: /\bnew\s+[A-Z][\w.]*\s*\(/g },
  { id: "array-literal", re: /(?:=|\(|,|\breturn)\s*\[/g },
  { id: "object-literal", re: /(?:=|\(|,|\breturn)\s*\{/g },
];

export function perFrameAllocFindings(path, code) {
  if (!isWebSrc(path)) return [];
  const out = [];
  for (const b of perFrameBodies(code))
    for (const a of ALLOCATIONS)
      for (const m of b.body.matchAll(a.re))
        out.push({ line: lineAt(code, b.start + m.index), fn: b.name, kind: a.id });
  return out;
}

// ── rule 3: GPU disposal / lifecycle ──────────────────────────────────────────────────────
// Nothing on the GPU is garbage-collected. Module-scoped and therefore decidable: a module that
// creates a geometry/material/texture/render-target and never mentions dispose gives what it
// created no release path in the file that owns it.
const GPU_CREATE = /\bnew\s+(?:THREE\.)?\w*(?:Geometry|Material|Texture|RenderTarget)\s*\(/g;

export function disposeFindings(path, code) {
  if (!isWebSrc(path) || /\bdispose\b/.test(code)) return [];
  const out = [];
  for (const m of code.matchAll(GPU_CREATE))
    out.push({ line: lineAt(code, m.index), text: m[0].trim() });
  return out;
}

// ── rule 4: dependency additions ──────────────────────────────────────────────────────────
const depNames = (pkg) => [
  ...Object.keys(pkg?.dependencies ?? {}).map((n) => ["dependencies", n]),
  ...Object.keys(pkg?.devDependencies ?? {}).map((n) => ["devDependencies", n]),
];

// True for THE HARNESS's own root package.json — and ONLY that. The path test alone is WRONG in
// an installed project, where repoRoot() is the GAME's root and its package.json may legitimately
// take any dependency; so it is conjoined with inHarnessRepo (true only in the harness's own
// clone) and settled by the on-disk manifest's name, which an Edit fragment cannot carry.
function isHarnessRoot(path, parsed, fsLike) {
  if (parsed?.name === "playdreams-harness") return true;
  if (slash(path) !== `${slash(REPO_ROOT)}/package.json` || !inHarnessRepo(REPO_ROOT)) return false;
  try {
    return JSON.parse(fsLike.readFileSync(path, "utf8")).name === "playdreams-harness";
  } catch {
    return false;
  }
}

const isShippedTemplatePkg = (p) =>
  /\.playdreams\/engines\/[^/]+\/templates\/[^/]+\/package\.json$/.test(p);

export function dependencyFindings(path, content, { fsLike = nodeFs, existing } = {}) {
  if (basename(path) !== "package.json" || !content) return [];
  let parsed = null;
  try {
    parsed = JSON.parse(content);
  } catch {
    /* an Edit fragment — handled below */
  }
  const harness = isHarnessRoot(path, parsed, fsLike);

  if (!parsed) {
    // A fragment. Worth scanning only for the BLOCKING case, where the allowlist is tiny and a
    // false positive costs one retry; elsewhere a fragment tells us nothing and we stay quiet.
    if (!harness) return [];
    const out = [];
    for (const m of content.matchAll(/"([@\w][^"]*)"\s*:\s*"[\^~>=<]*\d[^"]*"/g))
      if (!HARNESS_ALLOWED_DEV_DEPS.includes(m[1]))
        out.push({ level: "block", where: "harness root", name: m[1] });
    return out;
  }
  if (harness)
    return depNames(parsed)
      .filter(([field, n]) => field === "dependencies" || !HARNESS_ALLOWED_DEV_DEPS.includes(n))
      .map(([field, n]) => ({ level: "block", where: "harness root", name: n, field }));
  if (!isShippedTemplatePkg(slash(path))) return []; // a prototype's own deps are its business

  // A SHIPPED template: report only what this write ADDS over the manifest already on disk.
  let before = existing;
  if (before === undefined) {
    try {
      before = JSON.parse(fsLike.readFileSync(path, "utf8"));
    } catch {
      return [];
    }
  }
  const had = new Set(depNames(before).map(([f, n]) => `${f}:${n}`));
  return depNames(parsed)
    .filter(([f, n]) => !had.has(`${f}:${n}`))
    .map(([field, n]) => ({ level: "warn", where: "shipped web template", name: n, field }));
}

// ── rule 5: file size ─────────────────────────────────────────────────────────────────────
// Write only: an Edit carries a fragment, so the resulting total is unknowable and we stay silent.
export function fileSizeFindings(path, rawContent, isFullFile, thresholds) {
  if (!isFullFile || !isWebSrc(path) || !rawContent) return [];
  const lines = rawContent.split("\n").length;
  return lines > thresholds.fileLines ? [{ lines, limit: thresholds.fileLines }] : [];
}
