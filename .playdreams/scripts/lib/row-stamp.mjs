// ROW STAMP (Phase 2.1). Every telemetry row and every model-runs row carries the harness version
// that produced it and the role revision of the agent that produced it, so a report can split rows
// by release (before/after v1.193.0) and by persona revision without guessing from timestamps.
//
//   harnessVersion — `templateVersion` in .playdreams/template-manifest.json (the doctrine's source
//     of truth, the same order resolveHarnessVersion and the sync batch use), else the installed
//     `.playdreams/harness-version.json` marker, else "" (unknowable is blank, never guessed). Only
//     the manifest's first 4 KB is read: the field sits at the top and the file is ~350 KB.
//   roleRev — the 12-hex `role=` hash in the projected agent's GENERATED marker
//     (.agents/skills/<name>/role.md, lib/persona-rev.mjs markerRevs) for a versioned persona; "legacy"
//     for a marker without hashes; "none" for an agent with no versioned role (the main session,
//     general-purpose, Explore, a free-text run-log role).
//
// Reads a few KB, no spawn, no network, memoized per process. Never throws.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { HARNESS_ROOT, HARNESS_VERSION_FILE } from "../paths.mjs";
import { partsOf } from "./codex-release.mjs";
import { agentFile } from "./host.mjs";
import { markerRevs } from "./persona-rev.mjs";

const MANIFEST = ".playdreams/template-manifest.json";
const VERSION_RE = /"templateVersion"\s*:\s*"([^"]{1,40})"/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,30})?$/;
const AGENT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function head(fsLike, abs, n) {
  try {
    const fd = fsLike.openSync(abs, "r");
    try {
      const buf = Buffer.alloc(n);
      const got = fsLike.readSync(fd, buf, 0, n, 0);
      return buf.toString("utf8", 0, got);
    } finally {
      fsLike.closeSync(fd);
    }
  } catch {
    return null;
  }
}

const versions = new Map();
const revs = new Map();

/** The harness version for `root` (semver string), or "" when no source names one. */
export function harnessVersionOf(root = HARNESS_ROOT, fsLike = nodeFs) {
  const memo = fsLike === nodeFs;
  if (memo && versions.has(root)) return versions.get(root);
  let v = VERSION_RE.exec(head(fsLike, nodePath.join(root, MANIFEST), 4096) ?? "")?.[1] ?? "";
  if (!SEMVER_RE.test(v)) {
    try {
      const j = JSON.parse(fsLike.readFileSync(nodePath.join(root, HARNESS_VERSION_FILE), "utf8"));
      v = typeof j?.version === "string" ? j.version : "";
    } catch {
      v = "";
    }
  }
  if (!SEMVER_RE.test(v)) v = "";
  if (memo) versions.set(root, v);
  return v;
}

/** The role revision of agent `name` (`dispatch:` and a `plugin:` prefix are dropped). */
export function roleRevOf(name, { root = HARNESS_ROOT, fsLike = nodeFs } = {}) {
  const n = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/^dispatch:/, "")
    .replace(/^[\w-]+:(?=[^:]+$)/, "");
  if (!AGENT_RE.test(n)) return "none";
  const key = `${root}\0${n}`;
  const memo = fsLike === nodeFs;
  if (memo && revs.has(key)) return revs.get(key);
  const text = head(fsLike, nodePath.join(root, agentFile(n)), 16384);
  // The generated workers (pd-implementer, pd-reviewer) are not personas: no role revision.
  const worker = text?.includes("<!-- GENERATED from .playdreams/workers/");
  const r = text === null || worker ? null : markerRevs(text);
  const out = r && typeof r === "object" ? r.role : r === "legacy" ? "legacy" : "none";
  if (memo) revs.set(key, out);
  return out;
}

/** `{ harnessVersion, roleRev }` for a row produced by agent `name` (absent name: main session). */
export const rowStamp = (name, opts = {}) => ({
  harnessVersion: harnessVersionOf(opts.root, opts.fsLike),
  roleRev: roleRevOf(name, opts),
});

/** Fill the stamp fields a row does not already carry (an explicit value is never overwritten). */
export function withStamp(row, name, opts) {
  const s = rowStamp(name, opts);
  return {
    ...row,
    harnessVersion: row.harnessVersion ?? s.harnessVersion,
    roleRev: row.roleRev ?? s.roleRev,
  };
}

// --- version filtering for reports ------------------------------------------------------------

const parts = (v) => {
  const m = /^(\d+\.\d+\.\d+)(-codex\.\d+)?/.exec(String(v ?? ""));
  return m && partsOf(m[0]);
};

/** -1 | 0 | 1 comparing two versions, with the Codex number, or null when either does not parse. */
export function compareVersions(a, b) {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return null;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * Whether a row falls in `[since, until)`. A row with no harnessVersion predates stamping (it was
 * written before v1.193.x shipped this field), so it is BEFORE every version: `since` drops it,
 * `until` keeps it.
 */
export function inVersionRange(row, { since, until } = {}) {
  const v = row?.harnessVersion;
  const known = parts(v) !== null;
  if (since && (!known || compareVersions(v, since) < 0)) return false;
  if (until && known && compareVersions(v, until) >= 0) return false;
  return true;
}
