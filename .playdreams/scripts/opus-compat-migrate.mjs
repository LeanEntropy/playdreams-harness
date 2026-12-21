#!/usr/bin/env node
// opus-compat-migrate — convert a harness-installed project's prompt artifacts from Opus-4.8-era
// tuning to wording that is correct on EVERY Opus version, Opus 5 included.
//
//   node .playdreams/scripts/opus-compat-migrate.mjs [--root <path>] [--apply]
//
// DRY RUN BY DEFAULT: prints a unified diff of every proposed change and writes nothing. --apply
// writes, leaving a .opus-compat-bak sidecar per touched file. Idempotent — a converted project
// reports "already compatible". Only byte-exact 4.8-era text is rewritten; anything customized is
// reported as a flagged manual item. Deterministic tool gates are never stripped (see
// opus-compat-rules.mjs: GATE_PATTERNS + gatesPreserved).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CONFIG_CAPS,
  DEFAULT_SEVERITY,
  GATE_PATTERNS,
  gatesPreserved,
  importHazardFindings,
  NEGATION_RE,
  parseModuleExports,
  parseRouterImports,
  ROUTER_REL,
  RULES,
  routerFloorFindings,
  severityCounts,
  sortFlags,
} from "./opus-compat-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(HERE, "..", "..");
export const SETTINGS = ".claude/settings.json";
export const BAK_SUFFIX = ".opus-compat-bak";

// Hand-authored + canonical prompt surfaces. `.claude/{skills,contexts,agents}` are GENERATED
// (hand-edits are hook-blocked) and are inspected but never written.
export const SCAN_TARGETS = [
  { rel: "CLAUDE.md", layer: "hand" },
  {
    dir: ".playdreams",
    layer: "canonical",
    only: /^\.playdreams\/(harness-doctrine\.md|(agent-extensions|skills|personas|contexts|engines)\/.*\.md)$/,
  },
  { dir: ".claude/commands", layer: "hand" },
];
export const GENERATED_DIRS = [".claude/skills", ".claude/contexts", ".claude/agents"];
const SKIP_DIRS = new Set(["node_modules", ".git", "var", "dist", "_bmad", "harness-dev"]);

function walkMd(absDir, relBase, fsLike, out) {
  let entries;
  try {
    entries = fsLike.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = `${relBase}/${e.name}`;
    if (e.isDirectory()) walkMd(join(absDir, e.name), rel, fsLike, out);
    else if (e.name.endsWith(".md")) out.push(rel);
  }
  return out;
}

/** Every prompt-surface file to consider, relative to `root`, with its layer. */
export function collectFiles(root, fsLike = nodeFs) {
  const found = [];
  for (const t of SCAN_TARGETS) {
    if (t.rel) {
      if (fsLike.existsSync(join(root, t.rel))) found.push({ rel: t.rel, layer: t.layer });
      continue;
    }
    for (const rel of walkMd(join(root, t.dir), t.dir, fsLike, [])) {
      if (t.only && !t.only.test(rel)) continue;
      found.push({ rel, layer: t.layer });
    }
  }
  return found;
}

// --- planning: byte discipline ---------------------------------------------
//
// THE INVARIANT: an --apply must not alter a single byte outside the region a rule actually
// matched, and the sidecar must be byte-identical to what was on disk before the run.
//
// The planner therefore NEVER normalizes the file. It used to: `\r\n -> \n` for matching, then
// `\n -> \r\n` on the way out if the file contained ANY CRLF. On a mixed-EOL file (Windows game
// repos with autocrlf + tool churn — exactly the target environment) that silently promoted every
// LF-only line to CRLF, including lines no rule touched, and wrote the sidecar from the normalized
// copy, so a rollback did not reproduce the original.
//
// Instead: each literal is matched with an EOL-agnostic, LINE-BOUNDED regex against the raw text,
// and the replacement is rendered with the line ending of the line it lands on. Bytes outside the
// match are copied through untouched, whatever they are.

const RE_META = /[.*+?^${}()|[\]\\]/g;

/**
 * A regex matching `literal` under EITHER newline style. `lineBound` additionally requires the
 * match to start at a line start and end at a line end, so 4.8-era wording quoted mid-paragraph
 * is left for a human instead of being silently converted inside someone's sentence.
 */
function literalRe(literal, { lineBound = true } = {}) {
  const body = literal.replace(RE_META, "\\$&").replace(/\r?\n/g, "\\r?\\n");
  return new RegExp(lineBound ? `(?<![^\\n])${body}(?![^\\r\\n])` : body);
}

/** The dominant newline style of `raw`; "\n" when there is nothing to go on. */
function dominantEol(raw) {
  let crlf = 0;
  let lf = 0;
  for (const m of raw.matchAll(/\r\n|\n/g))
    if (m[0] === "\r\n") crlf++;
    else lf++;
  return crlf > lf ? "\r\n" : "\n";
}

/** The line ending terminating the line that ends at `index` (EOF -> the file's dominant style). */
function eolAt(raw, index, fallback) {
  if (raw.startsWith("\r\n", index)) return "\r\n";
  if (raw[index] === "\n") return "\n";
  return fallback;
}

/** Rewrite replacement text so ALL its own newlines are `eol` — whatever it arrived with. */
function renderEol(s, eol) {
  const lf = s.replaceAll("\r\n", "\n");
  return eol === "\r\n" ? lf.replaceAll("\n", "\r\n") : lf;
}

// Fenced code blocks are QUOTATION, not instruction: a doc that shows the old wording in a fence
// (a migration note, a changelog, this project's own docs) must be reported, never rewritten.
// Only well-formed open/close pairs count — a dangling fence marker suppresses nothing.
const FENCE_LINE_RE = /^[ \t]{0,3}(?:```|~~~)/;

function fenceRanges(raw) {
  const ranges = [];
  let pos = 0;
  let open = null;
  for (const line of raw.split(/(?<=\n)/)) {
    if (FENCE_LINE_RE.test(line)) {
      if (open === null) open = pos;
      else {
        ranges.push([open, pos + line.length]);
        open = null;
      }
    }
    pos += line.length;
  }
  return ranges;
}

const inFence = (ranges, i) => ranges.some(([a, b]) => i >= a && i < b);

/**
 * Replace the first line-bounded, non-fenced occurrence of `from` with `to`, preserving the line
 * endings of everything around it. Returns null when there is nothing to replace.
 * `to` is inserted through a FUNCTION replacement so `$&` / `$'` / `$$` inside it stay literal.
 */
function replaceLiteral(text, from, to, fallbackEol) {
  const m = literalRe(from).exec(text);
  if (!m || inFence(fenceRanges(text), m.index)) return null;
  const end = m.index + m[0].length;
  const eol = m[0].match(/\r\n|\n/)?.[0] ?? eolAt(text, end, fallbackEol);
  return text.slice(0, m.index) + renderEol(to, eol) + text.slice(end);
}

/** Insert `block` on its own line directly after the line-bounded anchor. Null when not applied. */
function insertAfter(text, anchor, block, fallbackEol) {
  if (literalRe(block, { lineBound: false }).test(text)) return null; // already there
  const m = literalRe(anchor).exec(text);
  if (!m || inFence(fenceRanges(text), m.index)) return null;
  const end = m.index + m[0].length;
  const eol = eolAt(text, end, fallbackEol);
  return text.slice(0, end) + eol + renderEol(block, eol) + text.slice(end);
}

// --- flags -----------------------------------------------------------------

const isGateLine = (line) => GATE_PATTERNS.some((re) => re.test(line));

function collectFlags(rel, text, rules) {
  const lines = text.split(/\r?\n/);
  const flags = [];
  for (const rule of rules) {
    if (rule.marker && text.includes(rule.marker)) continue;
    if (rule.flagScope === "targets" && !rule.files?.includes(rel)) continue;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isGateLine(line)) continue; // deterministic gate prose is never a finding
      for (const re of rule.flags ?? []) {
        const m = line.match(re);
        if (!m) continue;
        const at = line.indexOf(m[0]);
        if (rule.negationGuard && NEGATION_RE.test(line.slice(Math.max(0, at - 120), at))) break;
        if (rule.lookaheadSkip?.test(line.slice(at, at + 120))) break;
        flags.push({
          rel,
          line: i + 1,
          rule: rule.id,
          severity: rule.severity ?? DEFAULT_SEVERITY,
          text: line.trim().slice(0, 160),
          why: rule.why,
          suggestion: rule.suggestion,
        });
        break;
      }
    }
    const ff = rule.fileFlag;
    const ffScoped = ff && (ff.onlyFiles ? ff.onlyFiles.includes(rel) : rule.files?.includes(rel));
    if (ffScoped && !text.includes(ff.absent)) {
      const idx = lines.findIndex((l) => ff.anchorRe.test(l));
      flags.push({
        rel,
        line: idx >= 0 ? idx + 1 : 1,
        rule: rule.id,
        severity: rule.severity ?? DEFAULT_SEVERITY,
        text: idx >= 0 ? lines[idx].trim() : "(section not found)",
        why: ff.why,
        suggestion: rule.suggestion,
      });
    }
  }
  return flags;
}

/**
 * Plan one file. Pure: returns the converted text, never touches disk. `before` is the RAW
 * content exactly as read — it is what the .opus-compat-bak sidecar is written from.
 */
export function planFile({ rel, content, rules = RULES }) {
  const fallbackEol = dominantEol(content);
  let text = content;
  const changes = [];
  const alreadyConverted = [];
  for (const rule of rules) {
    if (rule.marker && text.includes(rule.marker)) {
      alreadyConverted.push(rule.id);
      continue;
    }
    // Scope check governs pairs, inserts AND subs: a rule that names its files must not reach
    // outside them through a sub, whichever kind of edit it happens to use.
    if (rule.files?.length && !rule.files.includes(rel)) continue;
    for (const p of rule.pairs ?? []) {
      // gatesPreserved is the hard stop: an AUTO edit may never drop a gate reference.
      if (!gatesPreserved(p.from, p.to)) continue;
      const next = replaceLiteral(text, p.from, p.to, fallbackEol);
      if (next === null) continue;
      text = next;
      changes.push({ rule: rule.id, kind: "replace" });
    }
    for (const ins of rule.inserts ?? []) {
      const next = insertAfter(text, ins.after, ins.insert, fallbackEol);
      if (next === null) continue;
      text = next;
      changes.push({ rule: rule.id, kind: "insert" });
    }
    for (const sub of rule.subs ?? []) {
      const hits = text.match(sub.re);
      if (!hits?.every((h) => gatesPreserved(h, sub.to))) continue;
      text = text.replace(sub.re, () => sub.to); // function form: `$&`/`$'` in `to` stay literal
      changes.push({ rule: rule.id, kind: "strip" });
    }
  }
  return {
    rel,
    before: content,
    after: text,
    changes,
    alreadyConverted,
    flags: collectFlags(rel, text, rules),
  };
}

// --- real-world variance: what IS this directory? ---------------------------

const ENGINE_PROBES = [
  { engine: "godot", any: ["project.godot", "Game/project.godot", "game/project.godot"] },
  { engine: "unity", any: ["ProjectSettings/ProjectVersion.txt", "Assets"] },
  { engine: "web", any: ["prototypes", "prototype-registry.json"] },
];

/**
 * Classify a candidate project without ever throwing. `kind`:
 *   missing        — path absent, or not a directory
 *   not-a-project  — a directory the harness was never installed into
 *   partial        — .playdreams/ exists but the install is incomplete/old
 *   harness        — a full harness install
 */
export function surveyProject(root, fsLike = nodeFs) {
  const abs = resolve(root);
  const notes = [];
  const out = { root: abs, kind: "missing", engine: "unknown", notes };
  let stat;
  try {
    stat = fsLike.statSync(abs);
  } catch {
    notes.push(`${abs} does not exist — nothing to scan`);
    return out;
  }
  if (!stat.isDirectory()) {
    notes.push(`${abs} is not a directory — --root must point at a project root`);
    return out;
  }
  const has = (p) => {
    try {
      return fsLike.existsSync(join(abs, p));
    } catch {
      return false;
    }
  };
  const hasClaudeMd = has("CLAUDE.md");
  if (!has(".playdreams")) {
    out.kind = "not-a-project";
    notes.push(
      hasClaudeMd
        ? "no .playdreams/ — not a harness install (a CLAUDE.md alone is not one); nothing to migrate"
        : "no .playdreams/ and no CLAUDE.md — not a harness install; nothing to migrate",
    );
    return out;
  }
  out.kind = has(".playdreams/harness-doctrine.md") ? "harness" : "partial";
  if (out.kind === "partial")
    notes.push(
      "old/partial install: no .playdreams/harness-doctrine.md — a pre-split layout keeps the doctrine inside CLAUDE.md. Run /migrate-claude-md (or update the harness) so the doctrine becomes a converted, harness-owned file.",
    );
  if (!hasClaudeMd)
    notes.push(
      "no CLAUDE.md — the generated model-routing block cannot be re-synced by projection-build.mjs",
    );
  try {
    const cfg = JSON.parse(fsLike.readFileSync(join(abs, ".playdreams/config.json"), "utf8"));
    if (typeof cfg.engine === "string") out.engine = cfg.engine;
  } catch {
    /* absent or malformed config: fall through to layout sniffing */
  }
  if (out.engine === "unknown")
    out.engine = ENGINE_PROBES.find((p) => p.any.some(has))?.engine ?? "unknown";
  return out;
}

// --- the project-owned router: probe it, never rewrite it -------------------

const EMPTY_PROBE = { present: false, method: "absent", exports: new Set(), hasDefault: false };

function routerSurface(root, fsLike) {
  const abs = join(root, ROUTER_REL);
  const scriptLayer = fsLike.existsSync(join(root, dirname(ROUTER_REL)));
  let source;
  try {
    if (!fsLike.existsSync(abs)) return { ...EMPTY_PROBE, exports: new Set(), scriptLayer };
    source = fsLike.readFileSync(abs, "utf8");
  } catch (e) {
    return { ...EMPTY_PROBE, exports: new Set(), scriptLayer, readError: e.message };
  }
  const parsed = parseModuleExports(source);
  return {
    present: true,
    scriptLayer,
    method: "parse",
    exports: parsed.names,
    hasDefault: parsed.hasDefault,
    star: parsed.star,
    tiers: null,
    tiersLine:
      source.split("\n").findIndex((l) => /export\s+const\s+TIERS\b|^const TIERS\b/.test(l)) + 1 ||
      1,
    sidecar: fsLike.existsSync(`${abs}.harness-new`),
  };
}

/** Static probe (no module execution). The default when planning synchronously. */
export function probeRouterSync(root, fsLike = nodeFs) {
  return routerSurface(resolve(root), fsLike);
}

/**
 * Probe the project's router by ACTUALLY IMPORTING it, so a customized-but-correct router is
 * judged on its real export surface (and its real tier map) rather than on a regex guess.
 * Falls back to the static parse when the module cannot be loaded, or when a virtual fs is in use.
 *
 * NOTE: importing EXECUTES the module's top level. That is the point — nothing else reveals what a
 * customized router really exports — and it is bounded: the only file ever imported is the
 * harness-seeded `model-router.mjs` of a project the operator named. Importers are parsed, never
 * loaded. A router that throws is caught and degrades to the static parse.
 */
export async function probeRouter(root, fsLike = nodeFs) {
  const abs = resolve(root);
  const surface = routerSurface(abs, fsLike);
  if (!surface.present || fsLike !== nodeFs) return surface;
  try {
    const url = `${pathToFileURL(join(abs, ROUTER_REL)).href}?opus-compat=${Date.now()}`;
    const ns = await import(url);
    return {
      ...surface,
      method: "import",
      exports: new Set(Object.keys(ns)),
      hasDefault: "default" in ns,
      star: false,
      tiers: ns.TIERS && typeof ns.TIERS === "object" ? ns.TIERS : null,
    };
  } catch (e) {
    return { ...surface, importError: e.message };
  }
}

const IMPORTER_DIRS = [".playdreams/scripts", ".playdreams/hooks", ".claude/hooks"];

/** Every static `model-router.mjs` import clause in the project's script/hook layer. */
function collectRouterImports(root, fsLike) {
  const out = [];
  for (const dir of IMPORTER_DIRS) {
    let entries = [];
    try {
      entries = fsLike.readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".mjs") || e.name === basename(ROUTER_REL)) continue;
      try {
        out.push(
          ...parseRouterImports(
            fsLike.readFileSync(join(root, dir, e.name), "utf8"),
            `${dir}/${e.name}`,
          ),
        );
      } catch {
        /* unreadable file: the prompt-surface walk reports it; nothing to parse here */
      }
    }
  }
  return out;
}

/** The two CODE findings: a router without the floor, and an import the router can't satisfy. */
function codeFindings(root, fsLike, probe) {
  const flags = routerFloorFindings(probe);
  const notes = [];
  if (!probe.present && !probe.scriptLayer)
    notes.push(
      "no .playdreams/scripts/ — the harness script layer is not installed here, so the reviewer-floor and import-hazard checks were skipped.",
    );
  if (probe.readError) notes.push(`${ROUTER_REL} unreadable: ${probe.readError}`);
  if (probe.present && probe.method === "parse")
    notes.push(
      `${ROUTER_REL} could not be imported${probe.importError ? ` (${probe.importError.split("\n")[0]})` : ""} — its export surface was verified by static parse only, and its tier map was not checked.`,
    );
  if (probe.sidecar)
    notes.push(
      `${ROUTER_REL}.harness-new is present: a harness update parked an updated router beside your customized one. Diff the two — adopting it is usually the whole fix.`,
    );
  if (probe.present) flags.push(...importHazardFindings(collectRouterImports(root, fsLike), probe));
  return { flags, notes };
}

function planSettings(root, fsLike, caps) {
  const abs = join(root, SETTINGS);
  if (!fsLike.existsSync(abs))
    return { note: `${SETTINGS} not found — subagent config caps not applied` };
  let raw;
  try {
    raw = fsLike.readFileSync(abs, "utf8");
  } catch (e) {
    return { note: `unreadable ${SETTINGS}: ${e.message} — subagent config caps not applied` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      flag: {
        rel: SETTINGS,
        line: 1,
        rule: "config-caps",
        severity: "MEDIUM",
        text: `unparseable JSON: ${e.message}`,
        why: "The subagent caps belong in this file's `env` block; it could not be parsed, so nothing was changed.",
        suggestion: caps.map((c) => `"${c.key}": "${c.value}"`).join(", "),
      },
    };
  }
  const next = { ...parsed, env: { ...(parsed.env ?? {}) } };
  const added = [];
  for (const c of caps) {
    if (c.key in next.env) continue; // never clobber a value the project already chose
    next.env[c.key] = c.value;
    added.push(c.key);
  }
  if (!added.length) return { alreadyConverted: { rel: SETTINGS, rule: "config-caps" } };
  const indent = raw.match(/\n(\s+)"/)?.[1].length ?? 2;
  const after = JSON.stringify(next, null, indent) + (raw.endsWith("\n") ? "\n" : "");
  return {
    file: {
      rel: SETTINGS,
      layer: "hand",
      before: raw,
      after,
      changes: added.map((key) => ({ rule: "config-caps", kind: "add", key })),
    },
  };
}

/**
 * Plan the whole migration for `root`. Writes nothing, and NEVER throws on a real-world project:
 * a missing root, a partial install, an unreadable file and a malformed config all degrade to a
 * note. Pass `routerProbe` (from `probeRouter`) to have the router judged by a real import;
 * without one the router is judged by a static parse. `planMigrationAsync` wires that up.
 */
export function planMigration({
  root = DEFAULT_ROOT,
  fsLike = nodeFs,
  config = true,
  code = true,
  routerProbe,
} = {}) {
  const abs = resolve(root);
  const survey = surveyProject(abs, fsLike);
  const files = [];
  const flags = [];
  const alreadyConverted = [];
  const notes = [...survey.notes];
  const empty = () => ({
    root: abs,
    survey,
    files,
    flags,
    alreadyConverted,
    notes,
    changedCount: 0,
    counts: severityCounts(flags),
  });
  // Nothing the harness owns lives here — scanning further would only invent findings.
  if (survey.kind === "missing" || survey.kind === "not-a-project") return empty();

  const read = (rel) => {
    try {
      return fsLike.readFileSync(join(abs, rel), "utf8");
    } catch (e) {
      notes.push(`unreadable ${rel}: ${e.message} — skipped`);
      return null;
    }
  };
  for (const { rel, layer } of collectFiles(abs, fsLike)) {
    const content = read(rel);
    if (content === null) continue;
    const p = planFile({ rel, content });
    if (p.after !== p.before) files.push({ ...p, layer });
    flags.push(...p.flags);
    for (const rule of p.alreadyConverted) alreadyConverted.push({ rel, rule });
  }
  if (config) {
    const s = planSettings(abs, fsLike, CONFIG_CAPS);
    if (s.file) files.push(s.file);
    if (s.flag) flags.push(s.flag);
    if (s.note) notes.push(s.note);
    if (s.alreadyConverted) alreadyConverted.push(s.alreadyConverted);
  }
  if (code) {
    const c = codeFindings(abs, fsLike, routerProbe ?? probeRouterSync(abs, fsLike));
    flags.push(...c.flags);
    notes.push(...c.notes);
  }
  // The generated layer is inspected, never written: fix canonical and reproject.
  for (const dir of GENERATED_DIRS) {
    for (const rel of walkMd(join(abs, dir), dir, fsLike, [])) {
      const content = read(rel);
      if (content === null) continue;
      const p = planFile({ rel, content });
      if (p.after === p.before && !p.flags.length) continue;
      const canonical = rel.replace(/^\.claude\//, ".playdreams/");
      if (fsLike.existsSync(join(abs, canonical)))
        notes.push(`generated ${rel} carries 4.8-era text — reproject after --apply`);
      else
        flags.push({
          rel,
          line: 1,
          rule: "generated-orphan",
          severity: "MEDIUM",
          text: "generated file with no canonical source",
          why: "This generated file carries 4.8-era text but has no canonical counterpart to edit; hand-edits here are hook-blocked.",
          suggestion: `Author the canonical source at ${canonical}, then run projection-build.mjs.`,
        });
    }
  }
  return {
    root: abs,
    survey,
    files,
    flags,
    alreadyConverted,
    notes,
    changedCount: files.reduce((n, f) => n + f.changes.length, 0),
    counts: severityCounts(flags),
  };
}

/** `planMigration` with the router verified by a real `import()`. Prefer this from a CLI. */
export async function planMigrationAsync(opts = {}) {
  const abs = resolve(opts.root ?? DEFAULT_ROOT);
  const fsLike = opts.fsLike ?? nodeFs;
  const routerProbe =
    opts.code === false ? undefined : (opts.routerProbe ?? (await probeRouter(abs, fsLike)));
  return planMigration({ ...opts, root: abs, routerProbe });
}

// --- apply -----------------------------------------------------------------

/** Write a plan. Backs each touched file up to <file>.opus-compat-bak unless backup:false. */
export function applyMigration(plan, { root, fsLike = nodeFs, backup = true } = {}) {
  const abs = resolve(root ?? plan.root ?? DEFAULT_ROOT);
  const written = [];
  const backups = [];
  const errors = [];
  for (const f of plan.files ?? []) {
    const target = join(abs, f.rel);
    try {
      if (backup) {
        // Backup FIRST: if the sidecar cannot be written, the original is left untouched rather
        // than rewritten with no way back. Copied byte-for-byte rather than re-serialized from
        // `f.before`, so the sidecar is the exact pre-run file even if it is not valid UTF-8.
        if (typeof fsLike.copyFileSync === "function")
          fsLike.copyFileSync(target, target + BAK_SUFFIX);
        else fsLike.writeFileSync(target + BAK_SUFFIX, f.before);
        backups.push(f.rel + BAK_SUFFIX);
      }
      fsLike.writeFileSync(target, f.after);
      written.push(f.rel);
    } catch (e) {
      errors.push({ rel: f.rel, error: e.message });
    }
  }
  return { written, backups, errors };
}

// --- unified diff (zero-dep LCS) -------------------------------------------

function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return [...a.map((l) => ["-", l]), ...b.map((l) => ["+", l])]; // pathological file: whole-body
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] =
        a[i] === b[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push(["=", a[i]]);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) ops.push(["-", a[i++]]);
    else ops.push(["+", b[j++]]);
  }
  while (i < n) ops.push(["-", a[i++]]);
  while (j < m) ops.push(["+", b[j++]]);
  return ops;
}

/** Minimal `diff -u` renderer. Returns "" when the two sides are identical. */
export function unifiedDiff(before, after, path, context = 3) {
  if (before === after) return "";
  const ops = lcsOps(
    before.replaceAll("\r\n", "\n").split("\n"),
    after.replaceAll("\r\n", "\n").split("\n"),
  );
  const keep = ops.map((o, k) =>
    o[0] === "="
      ? ops.slice(Math.max(0, k - context), k + context + 1).some((x) => x[0] !== "=")
      : true,
  );
  const out = [`--- a/${path}`, `+++ b/${path}`];
  let aLine = 1;
  let bLine = 1;
  let hunk = null;
  const flush = () => {
    if (!hunk) return;
    out.push(`@@ -${hunk.aStart},${hunk.aLen} +${hunk.bStart},${hunk.bLen} @@`, ...hunk.body);
    hunk = null;
  };
  for (let k = 0; k < ops.length; k++) {
    const [tag, line] = ops[k];
    if (keep[k]) {
      hunk ??= { aStart: aLine, bStart: bLine, aLen: 0, bLen: 0, body: [] };
      hunk.body.push(`${tag === "=" ? " " : tag}${line}`);
      if (tag !== "+") hunk.aLen++;
      if (tag !== "-") hunk.bLen++;
    } else flush();
    if (tag !== "+") aLine++;
    if (tag !== "-") bLine++;
  }
  flush();
  return out.join("\n");
}

// --- report ----------------------------------------------------------------

/**
 * Verdict for one project, worst first:
 *   hazard           — at least one HIGH finding (silent gate loss / under-powered reviews)
 *   needs-conversion — 4.8-era text to rewrite, or MEDIUM/LOW findings
 *   clean            — converted, nothing outstanding
 *   partial/missing/not-a-project — mirrors the survey
 */
export function statusOf(plan) {
  if (plan.survey?.kind === "missing") return "missing";
  if (plan.survey?.kind === "not-a-project") return "not-installed";
  if ((plan.counts?.HIGH ?? 0) > 0) return "hazard";
  return plan.changedCount || plan.flags.length ? "needs-conversion" : "clean";
}

const STATUS_MARK = {
  hazard: "[X]",
  error: "[X]",
  "needs-conversion": "[!]",
  clean: "[V]",
  "not-installed": "[-]",
  missing: "[-]",
};

function headlineOf(plan, status) {
  const rules = (sev) => [
    ...new Set(plan.flags.filter((f) => f.severity === sev).map((f) => f.rule)),
  ];
  if (status === "hazard") return rules("HIGH").join(", ");
  if (status === "missing" || status === "not-installed")
    return plan.survey.notes[0] ?? "nothing to migrate";
  if (status === "clean") return "converted — no 4.8-era text, reviewer floor in place";
  const bits = [];
  if (plan.changedCount)
    bits.push(
      `${plan.changedCount} change(s): ${[...new Set(plan.files.flatMap((f) => f.changes.map((c) => c.rule)))].join(", ")}`,
    );
  if (plan.flags.length)
    bits.push(`${plan.flags.length} flagged: ${rules("MEDIUM").concat(rules("LOW")).join(", ")}`);
  return bits.join(" · ");
}

/** One JSON-safe row per project for the fleet report (no Sets, no Maps, no absolute-only data). */
export function summarizeProject(plan) {
  const status = statusOf(plan);
  return {
    root: plan.root,
    kind: plan.survey?.kind ?? "unknown",
    engine: plan.survey?.engine ?? "unknown",
    status,
    counts: plan.counts ?? severityCounts(plan.flags),
    changedCount: plan.changedCount,
    headline: headlineOf(plan, status),
    highRules: [...new Set(plan.flags.filter((f) => f.severity === "HIGH").map((f) => f.rule))],
  };
}

const STATUS_RANK = {
  hazard: 0,
  error: 1,
  "needs-conversion": 2,
  "not-installed": 3,
  missing: 3,
  clean: 4,
};

/** Scan several projects. One bad project never stops the sweep. */
export async function planFleet(roots, opts = {}) {
  const rows = [];
  for (const r of roots) {
    try {
      rows.push(summarizeProject(await planMigrationAsync({ ...opts, root: r })));
    } catch (e) {
      rows.push({
        root: resolve(r),
        kind: "unknown",
        engine: "unknown",
        status: "error",
        counts: { HIGH: 0, MEDIUM: 0, LOW: 0 },
        changedCount: 0,
        headline: `scan failed: ${e.message}`,
        highRules: [],
      });
    }
  }
  return rows.sort(
    (a, b) =>
      (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
      b.counts.HIGH - a.counts.HIGH ||
      b.counts.MEDIUM - a.counts.MEDIUM ||
      b.changedCount - a.changedCount ||
      a.root.localeCompare(b.root),
  );
}

/** Fleet summary: one project per line, dangerous first, with the command to run next. */
export function formatFleetReport(rows) {
  const n = (v) => String(v).padStart(4);
  const L = [
    `opus-compat fleet report — ${rows.length} project(s), worst first`,
    "",
    "  ST   HIGH  MED  LOW   CHG  ENGINE   PROJECT",
  ];
  for (const r of rows) {
    const scanned = r.status !== "missing" && r.status !== "not-installed" && r.status !== "error";
    const cells = scanned
      ? `${n(r.counts.HIGH)} ${n(r.counts.MEDIUM)} ${n(r.counts.LOW)}  ${n(r.changedCount)}`
      : `${n("-")} ${n("-")} ${n("-")}  ${n("-")}`;
    L.push(
      `  ${STATUS_MARK[r.status] ?? "[?]"} ${cells}  ${(r.engine ?? "-").padEnd(7)}  ${r.root}`,
    );
    if (r.headline) L.push(`         -> ${r.headline}`);
  }
  const worst =
    rows.find((r) => r.status === "hazard") ?? rows.find((r) => r.status === "needs-conversion");
  L.push(
    "",
    "legend: [X] hazard (HIGH) · [!] needs conversion · [V] clean · [-] not a harness install",
    "",
    "next:",
  );
  if (worst) {
    L.push(`    node .playdreams/scripts/opus-compat-migrate.mjs --root "${worst.root}"`);
    L.push("        full diff + every finding for one project (writes nothing)");
    L.push(`    node .playdreams/scripts/opus-compat-migrate.mjs --root "${worst.root}" --apply`);
    L.push(`        write the prose conversion, leaving a ${BAK_SUFFIX} sidecar per file`);
  } else L.push("    nothing to do — every scanned project is converted");
  if (rows.some((r) => r.counts.HIGH))
    L.push(
      "",
      "HIGH findings are never auto-applied: they live in project-owned CODE (model-router.mjs).",
      "Read the per-project report and patch the router by hand — see the deployment guide.",
    );
  return L.join("\n");
}

/** Human report: diffs, what changed, what was already compatible, what needs a human. */
export function formatReport(plan, { diffs = true, applied = false } = {}) {
  const status = statusOf(plan);
  const L = [
    "opus-compat-migrate — Opus 4.8-era -> all-Opus (incl. Opus 5) prompt compatibility",
    `root: ${plan.root}`,
    `project: ${plan.survey?.kind ?? "unknown"} (engine: ${plan.survey?.engine ?? "unknown"})`,
    `mode: ${applied ? "APPLIED (files written)" : "dry run (nothing written)"}`,
    `verdict: ${status === "hazard" ? "HAZARD — act on the HIGH findings first" : status}`,
    "",
  ];
  if (status === "missing" || status === "not-installed") {
    L.push(...plan.survey.notes.map((s) => `    ${s}`), "", "next:", "    nothing to do");
    return L.join("\n");
  }
  if (diffs) for (const f of plan.files) L.push(unifiedDiff(f.before, f.after, f.rel), "");
  if (plan.changedCount) {
    L.push(`[V] ${plan.changedCount} change(s) across ${plan.files.length} file(s)`);
    for (const f of plan.files)
      L.push(`    ${f.rel}  (${[...new Set(f.changes.map((c) => c.rule))].join(", ")})`);
  } else {
    L.push("[V] already compatible — no 4.8-era text left to convert");
  }
  if (plan.alreadyConverted.length) {
    L.push("", `[=] already compatible: ${plan.alreadyConverted.length} rule(s) satisfied`);
    for (const a of plan.alreadyConverted) L.push(`    ${a.rel}  (${a.rule})`);
  }
  if (plan.flags.length) {
    const c = plan.counts ?? severityCounts(plan.flags);
    L.push(
      "",
      `[!] manual review: ${plan.flags.length} item(s) — ${c.HIGH} HIGH / ${c.MEDIUM} MEDIUM / ${c.LOW} LOW`,
    );
    if (c.HIGH)
      L.push(
        "    HIGH = it fails SILENTLY (a gate that disappears without a message, or a reviewer",
        "    weaker than the author). Fix these before any prose conversion.",
      );
    for (const f of sortFlags(plan.flags)) {
      L.push(`    [${f.severity}] ${f.rel}:${f.line}  [${f.rule}]  ${f.text}`);
      L.push(`        why: ${f.why}`);
      const lines = String(f.suggestion).split("\n");
      L.push(`        suggest: ${lines[0]}`);
      for (const extra of lines.slice(1)) L.push(`                 ${extra}`);
    }
  }
  if (plan.notes.length) {
    L.push("", "notes:");
    for (const n of plan.notes) L.push(`    ${n}`);
  }
  L.push("", "next:");
  if (plan.changedCount && !applied)
    L.push("    node .playdreams/scripts/opus-compat-migrate.mjs --apply     (write the changes)");
  if (
    plan.files.some((f) => f.layer === "canonical") ||
    plan.notes.some((n) => n.includes("reproject"))
  )
    L.push(
      "    node .playdreams/scripts/projection-build.mjs                (canonical layer changed — regenerate .claude/)",
    );
  if (applied) L.push(`    remove the ${BAK_SUFFIX} sidecars once you are happy with the result`);
  if (!plan.changedCount && !plan.flags.length) L.push("    nothing to do");
  return L.join("\n");
}

// --- CLI -------------------------------------------------------------------

/** Immediate subdirectories of `dir` that look like a project worth scanning. */
export function discoverProjects(dir, fsLike = nodeFs) {
  const abs = resolve(dir);
  let entries = [];
  try {
    entries = fsLike.readdirSync(abs, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
    .map((e) => join(abs, e.name))
    .filter(
      (p) => fsLike.existsSync(join(p, ".playdreams")) || fsLike.existsSync(join(p, "CLAUDE.md")),
    );
}

/**
 * Process exit codes. `--apply` is the only thing in this harness that writes into ANOTHER
 * repository, so a scripted caller must be able to tell "nothing to do" from "I could not write
 * half of it" and from "I typed the flag wrong". Silence-on-failure is the bug being fixed.
 */
export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 1, // malformed invocation — nothing was scanned or written
  WRITE_ERROR: 2, // --apply hit at least one write error
  HAZARD: 3, // --fail-on-hazard, and at least one project has HIGH findings / failed to scan
});

const BOOL_FLAGS = new Set([
  "help",
  "report",
  "apply",
  "no-backup",
  "no-config",
  "no-code",
  "json",
  "fail-on-hazard",
]);
const VALUE_FLAGS = new Set(["root", "scan"]);

const USAGE = [
  "usage: node .playdreams/scripts/opus-compat-migrate.mjs [options]",
  "  --root <path>      project to convert (repeatable; default: this harness install)",
  "  --scan <dir>       add every harness-looking subdirectory of <dir> (fleet sweep)",
  "  --report           one-line-per-project fleet summary, worst first (implies read-only)",
  "  --apply            write the changes (default: dry run, prints a unified diff)",
  "  --no-backup        do not leave .opus-compat-bak sidecars under --apply",
  "  --no-config        skip the .claude/settings.json subagent-cap rule",
  "  --no-code          skip the model-router reviewer-floor / import-hazard checks",
  "  --json             emit the machine-readable plan (or fleet rows) instead of the report",
  "  --fail-on-hazard   exit 3 when any scanned project has a HIGH finding (CI gate)",
  "",
  `exit codes: ${EXIT.OK} ok · ${EXIT.USAGE} malformed invocation (nothing scanned or written)`,
  `            ${EXIT.WRITE_ERROR} --apply hit a write error · ${EXIT.HAZARD} --fail-on-hazard and a HIGH finding exists`,
  "",
  "typical fleet sweep:  --report --scan C:/projects/games",
  "then, per project:    --root <project>            (read the diff + findings)",
  "                      --root <project> --apply    (write, with .opus-compat-bak sidecars)",
].join("\n");

/**
 * Parse the CLI. FAIL LOUDLY, never guess: an unknown flag, a stray positional, or `--root`/
 * `--scan` without a value returns `{ error }` and the CLI exits 1 having done nothing. The
 * accident this prevents is real — `--root --apply` and `--rootz <path> --apply` both used to
 * produce an EMPTY root list, fall through to the default, and rewrite the HARNESS CLONE instead
 * of the project the operator meant. Mirrors model-router.mjs's CLI contract.
 */
export function parseCliArgs(argv) {
  const flags = new Set();
  const root = [];
  const scan = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") {
      flags.add("help");
      continue;
    }
    if (!a.startsWith("--")) return { error: `unexpected argument: ${JSON.stringify(a)}` };
    const name = a.slice(2);
    if (BOOL_FLAGS.has(name)) {
      flags.add(name);
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      const value = argv[i + 1];
      // A missing value must not silently mean "not supplied", and the next FLAG must never be
      // eaten as this one's value (`--root --apply` is a mistake, not an empty root).
      if (value === undefined || value.startsWith("-"))
        return { error: `missing value for --${name} (expected --${name} <path>)` };
      (name === "root" ? root : scan).push(value);
      i++;
      continue;
    }
    return { error: `unknown flag: ${a}` };
  }
  return { flags, root, scan };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`opus-compat-migrate: ${parsed.error}`);
    console.error("nothing was scanned or written. Run with --help for usage.");
    process.exit(EXIT.USAGE);
  }
  const { flags, root: rootArgs, scan: scanArgs } = parsed;
  if (flags.has("help")) {
    console.log(USAGE);
    process.exit(EXIT.OK);
  }
  const roots = [...rootArgs, ...scanArgs.flatMap((d) => discoverProjects(d))];
  const opts = { config: !flags.has("no-config"), code: !flags.has("no-code") };
  const json = flags.has("json");
  const failOnHazard = flags.has("fail-on-hazard");

  if (flags.has("report") || roots.length > 1) {
    // Fleet mode is READ-ONLY on purpose: --apply is a per-project, eyes-on decision, and a sweep
    // that silently rewrote five projects at once is exactly the accident this tool must not have.
    const rows = await planFleet(roots.length ? roots : [DEFAULT_ROOT], opts);
    console.log(json ? JSON.stringify({ projects: rows }, null, 2) : formatFleetReport(rows));
    if (flags.has("apply") && !json)
      console.log("\n[X] --apply is ignored in fleet mode: convert one project at a time.");
    const bad = rows.some((r) => r.status === "hazard" || r.status === "error");
    process.exit(failOnHazard && bad ? EXIT.HAZARD : EXIT.OK);
  }

  const root = resolve(roots[0] ?? DEFAULT_ROOT);
  const plan = await planMigrationAsync({ root, ...opts });
  const apply = flags.has("apply");
  let result;
  if (apply) result = applyMigration(plan, { root, backup: !flags.has("no-backup") });
  if (json) {
    const { files, ...rest } = plan;
    console.log(
      JSON.stringify(
        {
          ...rest,
          status: statusOf(plan),
          files: files.map(({ rel, layer, changes }) => ({ rel, layer, changes })),
          writeErrors: result?.errors ?? [],
        },
        null,
        2,
      ),
    );
  } else {
    console.log(formatReport(plan, { applied: apply }));
  }
  // Write errors go to stderr in BOTH modes: a partially-failed --apply must be visible to a
  // script that only reads the exit code, and to a human who only reads the console.
  for (const e of result?.errors ?? []) console.error(`[X] could not write ${e.rel}: ${e.error}`);
  if (result?.errors.length) process.exit(EXIT.WRITE_ERROR);
  process.exit(failOnHazard && statusOf(plan) === "hazard" ? EXIT.HAZARD : EXIT.OK);
}
