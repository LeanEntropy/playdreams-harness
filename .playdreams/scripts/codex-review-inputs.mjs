// Input checks and witness selection for the Codex review wrapper (split out of
// codex-review-run.mjs for the 300-line cap). Nothing here spawns codex.
//
// RUN DIRECTORIES LIVE IN THE PROJECT (.playdreams/var/cache/codex-runs, 0700 on POSIX), never a
// shared temp dir: a run's meta.json names the pid that --cancel and the deadline kill, so a
// directory another local user can write would let them plant a pid. The cache root self-ignores
// (lib/project-tmp.mjs), so a run dir never shows in the containment diff's `git status`. --run ids match RUN_ID_RE (no separators, no
// dots), and on POSIX a run dir must be owned by this user and not group/world-writable.
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODES } from "./codex-review-prompt.mjs";
import { DEFAULT_OUTPUT_MODE, OUTPUT_MODES } from "./lib/codex-review-output.mjs";
import { repoRel } from "./lib/codex-snapshot.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { projectCacheDir } from "./lib/project-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

/** Where run dirs live: $CODEX_REVIEW_RUNS, else <root>/.playdreams/var/cache/codex-runs. */
export function runsBase(root = HARNESS_ROOT) {
  return process.env.CODEX_REVIEW_RUNS || projectCacheDir("codex-runs", { root });
}
export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** The run directory for a --run id; throws on an id that could name another path. */
export function runDirFor(id, base) {
  if (typeof id !== "string" || !RUN_ID_RE.test(id))
    throw new TypeError(`invalid --run id ${JSON.stringify(id)} (letters, digits, _ and - only)`);
  return join(base ?? runsBase(), id);
}

/** Create `dir` (and missing parents) private to this user. */
export function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  return dir;
}

/** POSIX: why a run dir must not be trusted (another owner, or group/world-writable), or null. */
export function untrustedRunDir(dir, { platform = process.platform, stat = statSync, uid } = {}) {
  if (platform === "win32") return null;
  const me = uid ?? process.getuid?.();
  for (const p of [dir, join(dir, "meta.json")]) {
    let st;
    try {
      st = stat(p);
    } catch {
      continue;
    }
    if (me !== undefined && st.uid !== me) return `${p} is owned by uid ${st.uid}, not this user`;
    if (st.mode & 0o022) return `${p} is group- or world-writable`;
  }
  return null;
}

export const git = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * --live: the file whose byte size proves the reviewer read THIS tree rather than the pushed
 * remote. `dirty` records whether it carries local edits — when it does, the size is unobtainable
 * from any remote copy and the proof is strictly stronger.
 */
export function pickWitness({ witness, targets = [], base, uncommitted, root }) {
  const candidates = [];
  if (witness) candidates.push(resolve(root, witness));
  for (const t of targets) candidates.push(resolve(root, t));
  if (!witness && (base || uncommitted)) {
    const args = base ? ["diff", "--name-only", `${base}...HEAD`] : ["diff", "--name-only", "HEAD"];
    for (const p of git(args, root).split("\n").filter(Boolean)) candidates.push(resolve(root, p));
  }
  for (const c of candidates) {
    if (!existsSync(c) || !statSync(c).isFile()) continue;
    return {
      path: c,
      bytes: statSync(c).size,
      dirty: git(["status", "--porcelain", "--", c], root).trim().length > 0,
    };
  }
  return null;
}

/** Snapshot review: the witness is a captured file — --witness if given, else a target, else a change. */
export function snapshotWitness(snap, witness, root) {
  const order = { target: 0, changed: 1, context: 2 };
  const want = witness ? repoRel(root, witness) : null;
  const f = want
    ? snap.files.find((x) => x.rel === want)
    : [...snap.files].sort((a, b) => order[a.role] - order[b.role])[0];
  return f ? { path: f.abs, bytes: f.bytes, dirty: false, rel: f.rel } : null;
}

/** The output mode a run is launched in: --output-mode, else the one-value default. */
export const outputModeFor = (o) => o["output-mode"] ?? DEFAULT_OUTPUT_MODE;

/** The wrapper args that reproduce a review — no output mode, run dir, or wait/print flags. */
export function rerunArgs(o) {
  const args = [o.mode];
  for (const t of o.targets ?? []) args.push("--target", t);
  for (const c of o.contexts ?? []) args.push("--context", c);
  for (const k of ["base", "focus", "role", "model", "authoredBy", "witness", "reasoning"])
    if (o[k] !== undefined) args.push(`--${k}`, String(o[k]));
  if (o["deadline-ms"] !== undefined) args.push("--deadline-ms", String(o["deadline-ms"]));
  for (const k of ["uncommitted", "live", "allow-bypass", "accept-unlisted"])
    if (o[k]) args.push(`--${k}`);
  return args;
}

/**
 * Warnings about what a snapshot review cannot see. A plan review snapshots only the plan: with no
 * --context and no --live, every claim it makes about existing code is uncheckable in the run.
 */
export function scopeWarnings(o) {
  if (o.mode !== "plan" || o.live || o.contexts?.length) return [];
  return [
    "plan review with no --context and no --live: the snapshot holds only the plan, so the reviewer cannot check any claim it makes about existing code — pass --context <path> for the code it names (or --live)",
  ];
}

export /** Validate the request; returns a stop result or null. Nothing is spawned or written. */
function checkInputs(o, root) {
  if (!MODES.includes(o.mode))
    throw new TypeError(
      `unknown review mode: ${JSON.stringify(o.mode ?? null)} (valid: ${MODES.join(", ")})`,
    );
  const m = o["output-mode"];
  if (m !== undefined && !OUTPUT_MODES.includes(m))
    throw new TypeError(
      `--output-mode must be one of ${OUTPUT_MODES.join(", ")}, got ${JSON.stringify(m)}`,
    );
  if (!o.targets?.length && !o.base && !o.uncommitted)
    return {
      status: "absent",
      reason: "nothing to review — pass --target <path>, --base <ref>, or --uncommitted",
    };
  for (const t of [...(o.targets ?? []), ...(o.contexts ?? [])]) {
    if (!existsSync(resolve(root, t))) return { status: "absent", reason: `does not exist: ${t}` };
    try {
      repoRel(root, t);
    } catch (err) {
      return { status: "absent", reason: `${err.message} (only repository files can be reviewed)` };
    }
  }
  const d = o["deadline-ms"];
  if (d !== undefined && !(Number.isInteger(Number(d)) && Number(d) > 0))
    throw new TypeError(`--deadline-ms must be a positive integer, got ${JSON.stringify(d)}`);
  return null;
}
