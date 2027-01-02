// ui-baseline — the per-feature UI baseline the art gate compares against (B12).
//
// Stamped ONCE per feature id, by feature-start.mjs (the only caller), under its lock: the Jen-class
// digest and per-file hashes (ui-digest.mjs, FULLY re-hashed — never from the cache), the enumeration
// policy, the git HEAD when there is one (informational), the newest Jen-class mtime
// (`lastUiChangeAt`, informational: when the UI last moved relative to this stamp), and the
// working-tree state of the Jen-class files (`uncommitted`: clean | dirty | unverifiable, mirrored as
// `startDirty` true | false | null + `dirtyFiles`) — the gate repeats a dirty start as a WARNING.
// A baseline is IMMUTABLE: `history` keeps every id ever stamped, and a stamp for a known id is
// refused — a feature cannot be restarted to re-baseline after its UI work. Written atomically to
// .playdreams/var/state/ui-baseline.json; hand-writes are refused by hooks/art-record-guard.mjs.
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { classifyPath } from "./ownership.mjs";
import { readJsonSafe, STATE_DIR } from "./paths.mjs";
import { uiSnapshot } from "./ui-digest.mjs";

export const UI_BASELINE = `${STATE_DIR}/ui-baseline.json`;

const git = (root, args) =>
  execFileSync("git", ["-c", "core.quotepath=off", "-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

function gitHead(root) {
  try {
    return git(root, ["rev-parse", "HEAD"]).trim();
  } catch {
    return null; // not a repo, no commits, or no git: the baseline does not need it
  }
}

/**
 * Jen-class files whose working tree differs from HEAD (modified, staged, deleted, untracked).
 * { status: "clean"|"dirty", files } — or { status: "unverifiable", reason } when git cannot answer
 * (no repo / no git). Git-IGNORED Jen-class files are invisible to git and so never count as dirty.
 */
export function uiUncommitted(root, { gameDir } = {}) {
  const gd = String(gameDir ?? gameDirRel(readConfig(root)) ?? ".").replaceAll("\\", "/") || ".";
  try {
    const wt = git(root, ["ls-files", "-z", "-m", "-d", "-o", "--exclude-standard", "--", gd]);
    const staged = git(root, ["diff", "--cached", "--name-only", "-z", "--relative", "--", gd]);
    const files = [
      ...new Set(
        `${wt}\0${staged}`
          .split("\0")
          .filter(Boolean)
          .map((p) => p.replaceAll("\\", "/"))
          .filter((p) => classifyPath(p, gd) === "jen"),
      ),
    ].sort();
    return { status: files.length ? "dirty" : "clean", files };
  } catch (e) {
    return {
      status: "unverifiable",
      reason: `git cannot answer: ${String(e?.message ?? e).split("\n")[0]}`,
    };
  }
}

export function readUiBaseline(root = ".") {
  const b = readJsonSafe(join(root, UI_BASELINE), null);
  return b && typeof b === "object" && typeof b.featureId === "string" ? b : null;
}

/** Every feature id that has ever been stamped (current + history). */
export function stampedIds(b) {
  if (!b) return [];
  return [b.featureId, ...(Array.isArray(b.history) ? b.history.map((h) => h.featureId) : [])];
}

export function stampUiBaseline(
  root,
  featureId,
  { gameDir, now = () => new Date(), uncommitted } = {},
) {
  if (!featureId) throw new TypeError("stampUiBaseline: a feature id is required");
  const prev = readUiBaseline(root);
  if (stampedIds(prev).includes(featureId))
    throw new Error(`feature ${featureId} already has a UI baseline — baselines are immutable`);
  const unc = uncommitted ?? uiUncommitted(root, { gameDir });
  const snap = uiSnapshot(root, { gameDir, trustCache: false });
  let last = 0;
  for (const rel of Object.keys(snap.files))
    try {
      last = Math.max(last, statSync(join(root, rel)).mtimeMs);
    } catch {}
  const history = prev
    ? [...(prev.history ?? []), { featureId: prev.featureId, at: prev.at, uiDigest: prev.uiDigest }]
    : [];
  const rec = {
    featureId,
    policy: snap.policy,
    uiDigest: snap.uiDigest,
    count: snap.count,
    files: snap.files,
    gitRevision: gitHead(root),
    uncommitted: unc,
    startDirty: unc.status === "dirty" ? true : unc.status === "clean" ? false : null,
    dirtyFiles: unc.files ?? [],
    lastUiChangeAt: last ? new Date(last).toISOString() : null,
    at: now().toISOString(),
    history,
  };
  const target = join(root, UI_BASELINE);
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, target);
  return rec;
}
