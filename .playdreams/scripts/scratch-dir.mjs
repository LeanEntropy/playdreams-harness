#!/usr/bin/env node
// scratch-dir — a per-dispatch scratch directory no other live owner can share (I290).
//
//   node .playdreams/scripts/scratch-dir.mjs --owner <dispatch-or-agent-id> [--base <dir>]
//
// WHY. Parallel dispatches pointed at ONE session scratchpad wrote same-named intermediates
// (`out.json`, `frames/`, `patch.diff`) over each other; each saw a healthy file, just not its own.
//
// HOW. The leaf is created EXCLUSIVELY (`mkdir` without `recursive`), so the filesystem — not a
// check-then-create race — decides ownership: two callers can never both succeed on one name. The
// name is deterministic (the owner, slugged); if the leaf already exists (a live owner holds it, or
// a stale one never cleaned up) the next `-2`, `-3` … suffix is tried. Never reuses an existing dir.
//
// BASE: --base, else $PLAYDREAMS_SCRATCH_DIR or $CLAUDE_SCRATCHPAD_DIR when it lies INSIDE the
// project, else <project>/.playdreams/var/tmp/scratch/<$CLAUDE_CODE_SESSION_ID or "session">.
// Never OS temp: PlayDreams keeps project files inside the project. Prints the absolute path.

import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { projectTmpRoot } from "./lib/project-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const MAX_SUFFIX = 1000;

/** Owner id -> a safe, deterministic leaf name (no separators, no dot segments). */
export function ownerSlug(owner) {
  return String(owner ?? "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function defaultBase(env = process.env, root = HARNESS_ROOT) {
  for (const set of [env.PLAYDREAMS_SCRATCH_DIR, env.CLAUDE_SCRATCHPAD_DIR]) {
    if (!set) continue;
    const rel = relative(resolve(root), resolve(set));
    if (rel && !escapesDir(rel)) return resolve(set);
  }
  const session = ownerSlug(env.CLAUDE_CODE_SESSION_ID) || "session";
  return join(projectTmpRoot(root), "scratch", session);
}

/** Allocate and return a fresh directory owned by `owner`. Throws when no owner is given. */
export function allocateScratchDir({ owner, base = defaultBase() } = {}) {
  const slug = ownerSlug(owner);
  if (!slug) throw new Error("scratch-dir: an --owner (dispatch or agent id) is required");
  const root = resolve(base);
  mkdirSync(root, { recursive: true }); // the shared parent may pre-exist; the LEAF may not
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const dir = join(root, n === 1 ? slug : `${slug}-${n}`);
    try {
      mkdirSync(dir); // exclusive: EEXIST means someone else holds this name
    } catch (e) {
      if (e.code === "EEXIST") continue;
      throw e;
    }
    try {
      writeFileSync(
        join(dir, ".owner.json"),
        `${JSON.stringify({ owner: String(owner), pid: process.pid, at: new Date().toISOString() })}\n`,
      );
    } catch {
      /* the marker is informational; the exclusive mkdir already decided ownership */
    }
    return dir;
  }
  throw new Error(
    `scratch-dir: ${MAX_SUFFIX} dirs for owner "${slug}" already exist under ${root}`,
  );
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  try {
    const base = val("--base");
    const dir = allocateScratchDir({ owner: val("--owner"), ...(base ? { base } : {}) });
    process.stdout.write(`${dir}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(EXIT.fail);
  }
}
