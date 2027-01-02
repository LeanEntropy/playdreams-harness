#!/usr/bin/env node
// STRAY HARNESS STATE — find (and optionally remove) `.playdreams/` trees that are not the
// project's real one.
//
// WHY THIS EXISTS: several harness writers used to resolve their write path from
// `process.cwd()`. In a HOOK that is not the repo root — it is whatever directory the tool
// call that triggered the hook was operating in — and every one of those writers calls
// `mkdirSync(dirname(p), { recursive: true })`, so a single stray write grew a whole
// `.playdreams/var/state/` tree beside the game's own files. One user accumulated eight of
// them (screenshots/, resources/weapons/, scripts/enemies/, assets/sprites/…) over five days
// and only noticed when `git add resources/layouts/floor_7/` swept a hook-liveness.json into
// the index. The writers are fixed (paths.mjs HARNESS_ROOT) and the ignore rules are now
// `**/`-anchored — but nothing retroactively cleans a repo that already has them, and there
// is no way to find them by eye.
//
// SAFETY: reporting is the default and `--clean` is the only thing that deletes. The real
// root-level `.playdreams/` is excluded by construction (only STRICT subdirectories are
// walked). A candidate must additionally look like harness state — a `.playdreams/` whose
// entries are only `var/` — so a nested REAL harness install (a game repo vendored inside
// another, a template tree) is reported as "not a stray" and never touched.
import "./lib/script-run.mjs";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { HARNESS_ROOT } from "./paths.mjs";

// Never descend into these: expensive, and none of them can hold a stray we put there.
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".godot",
  ".playdreams", // the real one — and any nested one is found via its PARENT, not by descending
  "Library", // Unity
  "Temp",
  "obj",
  "dist",
  "build",
  ".venv",
]);

// A stray `.playdreams/` holds ONLY runtime state — a `var/` directory and nothing else. A real
// installation always carries framework source beside it (scripts/, hooks/, skills/, engines/,
// harness-doctrine.md). Requiring "var/ only" is the conservative test: it can misjudge a
// half-deleted real install as a stray, so `--clean` still prints every path before removing.
export function classifyPlaydreamsDir(entries) {
  const names = entries.filter((e) => e !== "." && e !== "..");
  if (names.length === 0) return { stray: true, reason: "empty" };
  if (names.length === 1 && names[0] === "var") return { stray: true, reason: "var/ only" };
  return { stray: false, reason: `holds ${names.slice(0, 4).sort().join(", ")}` };
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// Every file under `dir`, relative to it — the evidence a report shows so the user can see
// exactly what would be deleted rather than trusting a directory count.
export function filesUnder(dir, base = dir, out = []) {
  for (const e of safeReaddir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, base, out);
    else out.push(relative(base, p).replaceAll(sep, "/"));
  }
  return out;
}

// Walk `root` for `.playdreams/` directories in STRICT subdirectories. The root's own
// `.playdreams/` is never a candidate: the walk only inspects children of directories it
// descends into, and it never descends into a `.playdreams/` at all.
export function findStrayState(root = HARNESS_ROOT) {
  const found = [];
  const walk = (dir) => {
    for (const e of safeReaddir(dir)) {
      if (!e.isDirectory()) continue;
      const p = join(dir, e.name);
      if (e.name === ".playdreams") {
        if (dir === root) continue; // the project's real harness home
        const verdict = classifyPlaydreamsDir(safeReaddir(p).map((x) => x.name));
        found.push({
          path: p,
          rel: relative(root, p).replaceAll(sep, "/"),
          ...verdict,
          files: verdict.stray ? filesUnder(p) : [],
        });
        continue; // never descend into a .playdreams/
      }
      if (SKIP_DIRS.has(e.name)) continue;
      walk(p);
    }
  };
  try {
    if (statSync(root).isDirectory()) walk(root);
  } catch {
    /* unreadable root → nothing to report */
  }
  return found;
}

export function formatReport(found, { root = HARNESS_ROOT, cleaned = null } = {}) {
  const strays = found.filter((f) => f.stray);
  const keeps = found.filter((f) => !f.stray);
  const lines = [];
  if (!strays.length) lines.push(`[stray-state] none found under ${root}`);
  else {
    lines.push(
      `[stray-state] ${strays.length} stray .playdreams/ ${strays.length === 1 ? "tree" : "trees"} under ${root}:`,
    );
    for (const s of strays) {
      lines.push(`  ${s.rel}  (${s.reason}${s.files.length ? `, ${s.files.length} file(s)` : ""})`);
      for (const f of s.files.slice(0, 5)) lines.push(`      ${f}`);
      if (s.files.length > 5) lines.push(`      … +${s.files.length - 5} more`);
    }
  }
  for (const k of keeps) lines.push(`  [kept] ${k.rel} — NOT a stray (${k.reason})`);
  if (cleaned === null && strays.length)
    lines.push("Re-run with --clean to remove them (nothing was deleted).");
  if (cleaned !== null)
    lines.push(`[stray-state] removed ${cleaned.length} of ${strays.length} stray tree(s).`);
  return lines.join("\n");
}

// Remove ONLY the entries already classified as strays. Takes the classified list rather than
// re-walking, so what gets deleted is exactly what the report printed.
export function cleanStrays(found, { rm = rmSync } = {}) {
  const removed = [];
  for (const f of found) {
    if (!f.stray) continue;
    try {
      rm(f.path, { recursive: true, force: true });
      removed.push(f.rel);
    } catch {
      /* leave it; the report still names it */
    }
  }
  return removed;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const rootFlag = argv.indexOf("--root");
  const root = rootFlag >= 0 && argv[rootFlag + 1] ? argv[rootFlag + 1] : HARNESS_ROOT;
  const found = findStrayState(root);
  const clean = argv.includes("--clean");
  const cleaned = clean ? cleanStrays(found) : null;
  console.log(formatReport(found, { root, cleaned }));
  // Exit 1 when strays remain, so a check can be scripted; --clean that removed them exits 0.
  process.exit(found.some((f) => f.stray) && !clean ? 1 : 0);
}
