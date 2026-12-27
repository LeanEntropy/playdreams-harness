import nodeFs from "node:fs";
import nodePath from "node:path";

// Which dirty paths an update may ignore when it demands a clean tree. A path is the UPDATE'S OWN
// dirt only when it can prove it: a telemetry log, a sidecar, the install-base record, the
// generated layer, or a file the install / post-steps wrote whose bytes still hash to what was
// written. Everything else is the user's change and still blocks. `hash` is injected
// (hashContent) — importing install-into.mjs here would close an import cycle.

// Agent worktree directories (.claude/worktrees/, .worktrees/) are scratch checkouts, never the
// project's own change, even when an older .gitignore does not cover them yet. The same holds for
// the project-local scratch and cache dirs (var/tmp, var/cache — lib/project-tmp.mjs), and for the
// runtime state ONLY harness code writes, which a project's own commit hooks may refuse to commit:
// var/memory (session notes, daily logs, overflow, handoff, transcript index — the memory hooks)
// and var/lessons (staged and sent by lesson code). Deliberately NOT volatile: var/state (the gate
// ledger — a record the user commits on purpose), var/companion, var/jen, var/dani, var/knowledge.
export const VOLATILE_RE =
  /^(\.playdreams\/var\/(tracking|tool-currency|tmp|cache|memory|lessons)|\.claude\/worktrees|\.worktrees)\//;

const LAST_INSTALL_REL = ".playdreams/var/state/last-install.json";
const POST_STEPS_REL = ".playdreams/var/state/post-steps.json";
const GENERATED_RE = /^\.claude\/(?:(?:skills|contexts|agents)\/|engine-manual\.md$)/;
const INSTALL_BASE_RE = /^\.playdreams\/install-base\//;
const SIDECAR_SUFFIX = ".harness-new";

const norm = (p) => String(p).replaceAll("\\", "/");

// Porcelain v1 quotes a path with special characters C-style: "dir with space/f.md".
function unquote(p) {
  const s = p.trim();
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  return s
    .slice(1, -1)
    .replace(/\\([\\"tn])/g, (_, c) => (c === "t" ? "\t" : c === "n" ? "\n" : c));
}

// Every path a `git status --porcelain` output names. A rename/copy names BOTH sides (destination
// first). Tolerates a trimmed first line (" M a" → "M a"), as a trimming gitRunner returns it.
export function dirtyPaths(porcelain) {
  const out = [];
  for (const line of String(porcelain ?? "").split(/\r?\n/)) {
    const m = /^([ MTADRCU?!]{1,2}) (.+)$/.exec(line);
    if (!m) continue;
    const [, xy, rest] = m;
    const arrow = /[RC]/.test(xy) ? rest.split(" -> ") : null;
    if (arrow && arrow.length === 2) out.push(unquote(arrow[1]), unquote(arrow[0]));
    else out.push(unquote(rest));
  }
  return out.filter(Boolean);
}

export function isVolatile(rel) {
  return VOLATILE_RE.test(norm(rel));
}

function readStamp(fsLike, root, rel, key) {
  try {
    const j = JSON.parse(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
    const m = j?.[key];
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}

export function updateOwnedDirty({ root, paths = [], hash, fsLike = nodeFs }) {
  const stamps = [
    readStamp(fsLike, root, LAST_INSTALL_REL, "written"),
    readStamp(fsLike, root, POST_STEPS_REL, "touched"),
  ];
  const unchangedSinceWritten = (rel) => {
    const recorded = stamps.map((s) => s[rel]).filter((h) => typeof h === "string" && h);
    if (!recorded.length || typeof hash !== "function") return false;
    let text;
    try {
      text = String(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
    } catch {
      return false; // a deleted file never matches
    }
    const h = hash(text);
    return recorded.includes(h);
  };
  const owned = [];
  const foreign = [];
  for (const p of paths) {
    const rel = norm(p);
    const mine =
      isVolatile(rel) ||
      rel.endsWith(SIDECAR_SUFFIX) ||
      INSTALL_BASE_RE.test(rel) ||
      GENERATED_RE.test(rel) ||
      unchangedSinceWritten(rel);
    (mine ? owned : foreign).push(rel);
  }
  return { owned, foreign };
}

// `git status --porcelain` entries with their kind: untracked ("??") or a tracked change.
export function statusEntries(porcelain) {
  const out = [];
  for (const line of String(porcelain ?? "").split(/\r?\n/)) {
    const m = /^([ MTADRCU?!]{1,2}) (.+)$/.exec(line);
    if (!m) continue;
    const code = m[1].trim() || "M";
    for (const p of dirtyPaths(line)) out.push({ path: norm(p), code, untracked: code === "??" });
  }
  return out;
}

// Every project path an install report says the update writes or deletes. `destOf` maps a shipped
// rel to its target path (a game-facing seed lands under the game dir); both spellings are kept.
export function plannedWrites(report, destOf = (r) => r) {
  const out = new Set();
  for (const key of ["copied", "refreshed", "removed", "engineForeignRemoved"])
    for (const raw of report?.[key] ?? []) {
      const r = norm(raw);
      out.add(r);
      try {
        out.add(norm(destOf(r)));
      } catch {
        /* unmappable — the shipped spelling stands */
      }
    }
  return [...out];
}

// The update's clean-tree verdict. Blocks on (1) a TRACKED change the update did not make and
// (2) an UNTRACKED path the update would write or delete — the only untracked material it could
// lose. Other untracked material (build output, APKs, store staging) never blocks. `planWrites`
// runs lazily, only when an untracked candidate exists (it costs a dry-run install); when it
// throws, every untracked candidate blocks — an unplanned write cannot be proven safe.
// → { blocking: [{ path, reason }] }
export function evaluateCleanTree({ porcelain, root, hash, fsLike = nodeFs, planWrites }) {
  const entries = statusEntries(porcelain).filter((e) => !isVolatile(e.path));
  const { owned } = updateOwnedDirty({ root, hash, fsLike, paths: entries.map((e) => e.path) });
  const ownedSet = new Set(owned);
  const blocking = [];
  const untracked = [];
  for (const e of entries) {
    if (ownedSet.has(e.path)) continue;
    if (e.untracked) untracked.push(e.path);
    else blocking.push({ path: e.path, reason: `tracked change (${e.code})` });
  }
  if (!untracked.length) return { blocking };
  let writes = null;
  try {
    writes = typeof planWrites === "function" ? (planWrites() ?? []) : null;
  } catch {
    writes = null;
  }
  for (const u of untracked) {
    if (writes === null) {
      blocking.push({ path: u, reason: "untracked — the update's writes could not be planned" });
      continue;
    }
    // Only a write onto a file that EXISTS can lose anything; a new file inside an untracked dir cannot.
    const hits = writes.filter(
      (w) =>
        (w === u || (u.endsWith("/") && w.startsWith(u))) &&
        fsLike.existsSync(nodePath.join(root, w)),
    );
    if (!hits.length) continue;
    blocking.push({
      path: u,
      reason: u.endsWith("/")
        ? `untracked dir — the update would overwrite or delete ${hits.length} file(s) inside, e.g. ${hits[0]}`
        : "untracked — the update would overwrite or delete it",
    });
  }
  return { blocking };
}

// The gate's report lines. `mode`: "block" (real run, refused), "force" (real run, --force) or
// "dry-run" (verdict only — a dry run writes nothing, so it reports instead of refusing).
export function cleanTreeLines(verdict, mode, { max = 40 } = {}) {
  const n = verdict.blocking.length;
  if (!n) return mode === "dry-run" ? ["[update] clean-tree gate: PASS"] : [];
  const head = {
    block: `[update] BLOCKED by ${n} path(s): commit or stash them so the update lands as one reviewable diff, or re-run with --force.`,
    force: `[update] --force: proceeding past ${n} path(s) the clean-tree gate would block:`,
    "dry-run": `[update] clean-tree gate: the real update would be BLOCKED by ${n} path(s):`,
  }[mode];
  const lines = [head, ...verdict.blocking.slice(0, max).map((b) => `    ${b.path} — ${b.reason}`)];
  if (n > max) lines.push(`    … and ${n - max} more`);
  return lines;
}
