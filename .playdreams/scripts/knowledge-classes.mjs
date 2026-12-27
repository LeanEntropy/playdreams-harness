// THE TWO CLASSES THAT NEVER AGE — the guard rail in front of knowledge staleness.
//
// Aging a doc toward `stale` on arithmetic alone is cheap and honest, but LOW USAGE IS NOT
// OBSOLESCENCE. Two whole families of harness prose are read rarely BY CONSTRUCTION and would be
// the first things an age counter flagged:
//   • PINNED — episodic material. Release verification, security guardrails, migration/upgrade
//     guides are read once per ship or once per migration. A quiet quarter is their normal shape.
//   • MUST-RETAIN — load-bearing by reference. A doc a hook, gate, CLI, command, persona, skill or
//     the doctrine POINTS AT is required whether or not telemetry ever saw it opened. It is also
//     the honest answer to this instrument's blind spot: `hooks/log-knowledge.mjs` only sees
//     tool-mediated reads, so a doc read via `cat` in Bash, or pasted into a dispatch prompt,
//     registers zero reads while being read constantly.
//
// PURE + offline: node:fs only, one bounded text scan, no network, no child processes.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { normalizeRel } from "./knowledge-paths.mjs";

// ── PINNED ───────────────────────────────────────────────────────────────────
// Name tokens, matched case-insensitively against the BASENAME of anything under an
// `agent-extensions/` directory. One justification each — a token without one does not belong.
export const PINNED_TOKENS = Object.freeze([
  "release", // read once per ship (covers `_android-release-verification.md`)
  "security", // the export guardrails must survive a quiet quarter
  "migration", // read only while a migration is running
  "migrate", // same, other spelling
  "upgrade", // episodic by nature (engine upgrades)
  "store-deployment", // per-ship, like release
  "verdict-contract", // the shared gate contract every new gate depends on
  "game-containment", // a hard rule with a hook behind it
  "harness-insights", // the learning loop's own doc
  "telemetry", // measuring the measurer with its own measurement is circular
  "memory-budget", // continuity rule, consulted when continuity breaks
  "lessons", // the learning channel's contract
]);

// Pinned wherever they live: the entry points and the indexes. Each is either the operating
// manual itself or the file an agent is told to consult before a whole class of work.
export const PINNED_BASENAMES = Object.freeze([
  "CLAUDE.md",
  "harness-doctrine.md",
  "coding-standards.md",
  "mcp-quick-reference.md",
  "scripts-index.md",
]);

/** The pin reason for `rel`, or null. */
export function pinnedReason(rel) {
  const p = normalizeRel(rel);
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (PINNED_BASENAMES.includes(base)) return `entry point (${base})`;
  if (!p.includes("agent-extensions/")) return null;
  const lower = base.toLowerCase();
  const hit = PINNED_TOKENS.find((t) => lower.includes(t));
  return hit ? `episodic material (name contains "${hit}")` : null;
}

// ── MUST-RETAIN ──────────────────────────────────────────────────────────────
// The reference graph's sources. Each entry is a class label plus where to read from: a `dir`
// (walked, filtered by `ext`) or an `exact` file. Bounded on purpose — this is the set of places
// that can OBLIGE an agent to read a doc.
export const REFERENCE_SOURCES = Object.freeze([
  { sourceClass: "hook", dir: ".playdreams/hooks", ext: ".mjs" },
  { sourceClass: "cli", dir: ".playdreams/scripts", ext: ".mjs" },
  { sourceClass: "command", dir: ".claude/commands", ext: ".md" },
  { sourceClass: "settings", exact: ".claude/settings.json" },
  { sourceClass: "doctrine", exact: ".playdreams/harness-doctrine.md" },
  { sourceClass: "doctrine", exact: ".claude/engine-manual.md" },
  { sourceClass: "doctrine", exact: "CLAUDE.md" },
  { sourceClass: "persona", dir: ".playdreams/personas" },
  { sourceClass: "skill", dir: ".playdreams/skills", ext: "SKILL.md" },
]);

// A bare basename only counts as a reference when it identifies ONE doc. These name a hundred
// files each, so seeing the string proves nothing; they still match by full path.
export const GENERIC_BASENAMES = Object.freeze([
  "SKILL.md",
  "agent.md",
  "README.md",
  "index.md",
  "MEMORY.md",
  "CLAUDE.md",
]);

// Anything that looks like a file name. Deliberately loose — a miss in the lookup map costs
// nothing, and being loose is what lets `_telemetry.md`, `docs/GDD.md` and
// `engines/godot/agent-extensions/coding-standards.md` all resolve from the same scan.
const TOKEN_RE = /[\w./@-]*[\w-]+\.[A-Za-z0-9]{1,6}/g;

function listFiles(fs, root, dir, ext, out) {
  let entries;
  try {
    entries = fs.readdirSync(nodePath.join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) listFiles(fs, root, rel, ext, out);
    // A TEST is never a reference source. Suites that enumerate the skill or extension tree
    // (`gds-skill-targets.test.mjs` names 98 of them) would blanket-protect most of the inventory
    // and make must-retain meaningless — a test asserting a file exists is not an agent being told
    // to read it.
    else if (/\.test\.[A-Za-z]+$/.test(rel)) continue;
    else if (!ext || rel.endsWith(ext)) out.push(rel);
  }
  return out;
}

/** Every source file to scan, as `{rel, sourceClass}`. */
export function referenceSourceFiles(root = ".", { fsLike = nodeFs } = {}) {
  const out = [];
  for (const s of REFERENCE_SOURCES) {
    if (s.exact) {
      if (fsLike.existsSync(nodePath.join(root, s.exact)))
        out.push({ rel: s.exact, sourceClass: s.sourceClass });
      continue;
    }
    for (const rel of listFiles(fsLike, root, s.dir, s.ext, []))
      out.push({ rel, sourceClass: s.sourceClass });
  }
  return out;
}

/**
 * THE REFERENCE GRAPH. `Map<inventoryRel, {sourceClass, source}>` — the FIRST reference found for
 * each knowledge file, which is all a must-retain verdict needs to state its reason. A file never
 * references itself into must-retain (the doctrine naming the doctrine proves nothing).
 */
export function referenceGraph(inventory, root = ".", { fsLike = nodeFs } = {}) {
  const byBase = new Map();
  for (const e of inventory) {
    const rel = normalizeRel(e.rel);
    const base = rel.slice(rel.lastIndexOf("/") + 1);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(rel);
  }
  const found = new Map();
  for (const src of referenceSourceFiles(root, { fsLike })) {
    let text;
    try {
      text = fsLike.readFileSync(nodePath.join(root, src.rel), "utf8");
    } catch {
      continue;
    }
    for (const raw of String(text).replaceAll("\\", "/").match(TOKEN_RE) ?? []) {
      // Leading `/` and `./` carry no identity, so `/SKILL.md` must reduce to the BARE generic
      // name and be rejected. Without this, one template literal writing `${dir}/SKILL.md`
      // suffix-matched every SKILL.md in the tree and protected 55 files at a stroke.
      const tok = raw.replace(/^\.?\/+/, "");
      const base = tok.slice(tok.lastIndexOf("/") + 1);
      for (const rel of byBase.get(base) ?? []) {
        if (rel === src.rel || found.has(rel)) continue;
        const bare = tok === base;
        if (bare && GENERIC_BASENAMES.includes(base)) continue;
        // A suffix must land on a segment boundary: `_a.md` never matches `_extra.md`.
        if (!bare && !rel.endsWith(`/${tok}`) && rel !== tok) continue;
        found.set(rel, { sourceClass: src.sourceClass, source: src.rel });
      }
    }
  }
  return found;
}
