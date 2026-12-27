import { hashContent } from "./install-into.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { createBaseResolver } from "./lib/install-base-content.mjs";

// The 3-way merge moved to lib/install-base-content.mjs; re-exported so this module's API holds.
export { mergeThreeWay } from "./lib/install-base-content.mjs";

// The git-facing half of the sidecar resolver: acquiring a trustworthy MERGE BASE, running the
// 3-way merge, and finding sidecars git happens to track. Split from resolve-sidecars.mjs so the
// decision logic there stays readable; nothing here decides anything.

export const SIDECAR_SUFFIX = ".harness-new";
export const MANIFEST_REL = ".playdreams/template-manifest.json";

// Raw stdout, deliberately NOT trimmed: this reads FILE CONTENT through git, and a base stripped of
// its trailing newline makes merge-file report "\ No newline at end of file" on the last line —
// conflicting exactly where a project's append lives.
// stderr is captured, never inherited: a probe that fails (`git show <rev>:<path>` for a path the
// rev lacks) is an expected answer here, and its raw `fatal:` line must not reach the user.
export const gitOut = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

// The verdict text for a path upstream ADDED this release while the project already had its own
// file there: there is no common ancestor because there is no common file. Fail closed.
export function nameClashEvidence(file) {
  return (
    `upstream added a file at a path you already own — name clash, not a merge: ${file}. ` +
    `The harness now ships its own ${file} (saved as ${file}${SIDECAR_SUFFIX}). Move your file to ` +
    "another path (and update whatever loads it), then adopt upstream's: " +
    `node .playdreams/scripts/update-harness.mjs --adopt ${file}`
  );
}

// The project commit carrying the PREVIOUS harness version. Deterministic: walk the commits that
// touched the shipped manifest, newest first, and take the first whose templateVersion is the
// previous one (or, absent that, any version other than the one now on disk).
export function findProjectBaseRev({ gitRunner, cwd, currentVersion, previousVersion = null }) {
  let revs;
  try {
    revs = gitRunner(["log", "--format=%H", "-n", "60", "--", MANIFEST_REL], cwd)
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
  const versions = new Map();
  for (const rev of revs) {
    try {
      versions.set(
        rev,
        JSON.parse(gitRunner(["show", `${rev}:${MANIFEST_REL}`], cwd)).templateVersion ?? null,
      );
    } catch {
      /* unreadable manifest at that rev — skip it */
    }
  }
  if (previousVersion) for (const [rev, v] of versions) if (v === previousVersion) return rev;
  for (const [rev, v] of versions) if (v && v !== currentVersion) return rev;
  return null;
}

// A candidate base is trusted only when its bytes are a KNOWN STOCK version of the file. On the
// project-git route that is what stops a CONTAMINATED base (the project's own edit, preserved by an
// earlier update) reading as "never touched" and destroying the customization. On the upstream route
// it catches a WRONG previousCommit, where a clean merge against the wrong base could resurrect or
// duplicate lines. With no shipped hash list for the path there is nothing to check against, so an
// upstream blob is accepted (it IS upstream) and a project-git one is not (unverifiable there means
// unusable — it is the project's own tree).
function trustBase(text, { rel, theirs, stockHashes, upstream = false }) {
  if (text == null) return null;
  const h = hashContent(text);
  if (h === hashContent(theirs)) return text;
  const known = stockHashes?.[rel];
  if (Array.isArray(known)) return known.includes(h) ? text : null;
  return upstream ? text : null;
}

const ADDED_UPSTREAM = Symbol("added-upstream");

// Route 2: the upstream harness at the commit the project last installed. fetchState memoizes the
// one --depth 1 fetch that makes that commit reachable in an otherwise shallow cache clone.
function fromUpstream({ gitRunner, dir, commit, srcRel, fetchState, theirs, stockHashes, ...o }) {
  const rel = srcRel ?? o.rel;
  if (!commit || !dir) return null;
  if (!fetchState.done) {
    fetchState.done = true;
    fetchState.ok = false;
    try {
      gitRunner(["cat-file", "-e", `${commit}^{commit}`], dir);
      fetchState.ok = true;
    } catch {
      try {
        gitRunner(["fetch", "--depth", "1", "origin", commit], dir);
        fetchState.ok = true;
      } catch {
        /* offline, or the commit is gone from the remote */
      }
    }
  }
  if (!fetchState.ok) return null;
  // Asked BEFORE `git show`: a path absent at the previous commit is a file upstream added since —
  // a name clash with the project's own file, not a missing base. ls-tree answers it silently.
  try {
    if (gitRunner(["ls-tree", "--name-only", commit, "--", rel], dir).trim() === "")
      return ADDED_UPSTREAM;
  } catch {
    /* unanswerable — fall through to the show, which fails closed */
  }
  try {
    const t = gitRunner(["show", `${commit}:${rel}`], dir);
    return trustBase(t, { rel, theirs, stockHashes, upstream: true });
  } catch {
    return null;
  }
}

// Route 1: the project's own history at the revision that carried the previous harness version.
function fromProjectGit({ gitRunner, cwd, rev, rel, theirs, stockHashes }) {
  if (!rev) return null;
  try {
    return trustBase(gitRunner(["show", `${rev}:${rel}`], cwd), { rel, theirs, stockHashes });
  } catch {
    return null;
  }
}

// Route 0: the per-file base install() recorded in .playdreams/install-base/. The recorded HASH is
// the truth; content is accepted only when it hashes to it. When ours or theirs already IS the
// recorded base, that text is the base (exact, no lookup). Otherwise the record's own routes: the
// stored blob, the project's history, the upstream clone at record.commit.
function fromRecord({ record, rel, ours, theirs, gitRunner, cwd, dir, fsLike, fetchState }) {
  const recorded = record?.files?.[rel];
  if (!recorded) return null;
  if (hashContent(theirs) === recorded) return theirs;
  if (ours != null && hashContent(ours) === recorded) return ours;
  try {
    fetchState.recordResolver ??= createBaseResolver({
      targetRoot: cwd,
      sourceRoot: dir,
      record,
      hash: hashContent,
      gitRunner,
      ...(fsLike ? { fsLike } : {}),
    });
    return fetchState.recordResolver.contentFor(rel, rel, theirs);
  } catch {
    return null;
  }
}

// The recorded base first, then upstream (uncontaminated by construction), then the project's
// history. None → no base, and the caller must fail closed. Returns { base, route, clash? } —
// clash: upstream did not have the file at the previous commit (it is new upstream).
export function resolveBase(o) {
  const rec = fromRecord(o);
  if (rec != null) return { base: rec, route: "recorded" };
  const up = fromUpstream(o);
  if (up === ADDED_UPSTREAM) return { base: null, route: null, clash: true };
  if (up != null) return { base: up, route: "upstream-cache" };
  const local = fromProjectGit(o);
  if (local != null) return { base: local, route: "project-git" };
  return { base: null, route: null };
}

// Sidecars are generated artifacts, but nothing stops one being COMMITTED (*.harness-new is not in
// the shipped .gitignore block), and a committed one survives every later update — a real field
// case, where a .mcp.json.harness-new from an old update was still tracked releases later. One
// `git ls-files` finds every tracked sidecar, INCLUDING ones already gone from the working tree.
export function trackedSidecars({ gitRunner, cwd }) {
  try {
    return new Set(
      gitRunner(["ls-files", "-z", "--", `*${SIDECAR_SUFFIX}`], cwd)
        .split("\0")
        .filter(Boolean)
        .map((p) => p.replaceAll("\\", "/")),
    );
  } catch {
    return new Set();
  }
}
