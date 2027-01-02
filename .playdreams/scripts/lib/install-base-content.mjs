import nodeFs from "node:fs";
import nodePath from "node:path";
import { tagOf } from "./codex-release.mjs";
import { execFileSync } from "./env-child.mjs";
import { readBaseBlob } from "./install-base.mjs";
import { projectTmpRoot } from "./project-tmp.mjs";

// Acquires the merge-base CONTENT for a recorded (or legacy, unrecorded) file, plus the 3-way merge
// itself. Every route is best-effort: any git failure falls through to the next route, never throws.
// `hash` is injected (hashContent) — importing install-into.mjs here would close an import cycle.

// Raw stdout, deliberately NOT trimmed: this reads FILE CONTENT through git, and a base stripped of
// its trailing newline makes merge-file report "\ No newline at end of file" on the last line.
const rawGit = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

const HISTORY_DEPTH = "60";
const ZERO_SHA = /^0+$/;

export function createBaseResolver({
  targetRoot,
  sourceRoot,
  record = null,
  stockHashes = {},
  hash,
  gitRunner = rawGit,
  fsLike = nodeFs,
  legacy = null,
}) {
  const reachable = new Map(); // ref → bool: one fetch attempt per ref per resolver
  const tryGit = (args, cwd) => {
    try {
      return gitRunner(args, cwd);
    } catch {
      return null;
    }
  };

  // trustBase: equal to the incoming upstream, or a known stock hash; with no stock entry, only an
  // upstream (source-repo) candidate is acceptable.
  const trusted = (text, srcRel, theirs, upstream) => {
    if (text == null) return false;
    const h = hash(text);
    if (typeof theirs === "string" && h === hash(theirs)) return true;
    const known = stockHashes?.[srcRel];
    if (Array.isArray(known)) return known.includes(h);
    return upstream;
  };

  const ensureRef = (ref, fetchArgs) => {
    if (!sourceRoot || !ref) return false;
    if (reachable.has(ref)) return reachable.get(ref);
    let ok = tryGit(["cat-file", "-e", `${ref}^{commit}`], sourceRoot) != null;
    if (!ok) ok = tryGit(["fetch", "--depth", "1", "origin", ...fetchArgs], sourceRoot) != null;
    if (ok) ok = tryGit(["cat-file", "-e", `${ref}^{commit}`], sourceRoot) != null;
    reachable.set(ref, ok);
    return ok;
  };

  const fromSource = (ref, fetchArgs, srcRel) =>
    ensureRef(ref, fetchArgs) ? tryGit(["show", `${ref}:${srcRel}`], sourceRoot) : null;

  // Newest-first blobs of the last N target commits touching destRel; first accepted one wins.
  const fromTargetHistory = (destRel, accept) => {
    if (!targetRoot) return null;
    const log = tryGit(
      ["log", "--format=", "--raw", "--no-abbrev", "-n", HISTORY_DEPTH, "--", destRel],
      targetRoot,
    );
    if (!log) return null;
    const seen = new Set();
    for (const line of log.split("\n")) {
      const sha = line.startsWith(":") ? line.split(/\s+/)[3] : null;
      if (!sha || ZERO_SHA.test(sha) || seen.has(sha)) continue;
      seen.add(sha);
      const text = tryGit(["cat-file", "blob", sha], targetRoot);
      if (text != null && accept(text)) return text;
    }
    return null;
  };

  function viaRecord(destRel, srcRel, recorded) {
    const isRecorded = (t) => t != null && hash(t) === recorded;
    const blob = readBaseBlob(targetRoot, recorded, { fsLike });
    if (isRecorded(blob)) return blob;
    const hist = fromTargetHistory(destRel, isRecorded);
    if (hist != null) return hist;
    const c = record.commit;
    const src = c ? fromSource(c, [c], srcRel) : null;
    return isRecorded(src) ? src : null;
  }

  function viaLegacy(destRel, srcRel, theirs) {
    const pick = (t) => (trusted(t, srcRel, theirs, true) ? t : null);
    if (legacy.commit) {
      const t = pick(fromSource(legacy.commit, [legacy.commit], srcRel));
      if (t != null) return t;
    }
    if (legacy.version) {
      const tag = tagOf(legacy.version);
      const t = pick(fromSource(tag, ["tag", tag], srcRel));
      if (t != null) return t;
    }
    return fromTargetHistory(destRel, (t) => trusted(t, srcRel, theirs, false));
  }

  return {
    contentFor(destRel, srcRel, theirs) {
      const recorded = record?.files?.[destRel];
      if (recorded) return viaRecord(destRel, srcRel, recorded);
      if (legacy) return viaLegacy(destRel, srcRel, theirs);
      return null;
    },
  };
}

// git merge-file is LINE-based, so a CRLF working copy against an LF base (exactly what a Windows
// core.autocrlf checkout plus `git show` produces) makes EVERY line differ and turns a trivial merge
// into a whole-file conflict. Same for a missing final newline on one side. Normalize both, merge on
// LF, then restore whatever convention `ours` had.
const hasCrlf = (t) => /\r\n/.test(String(t));
const prep = (t) => {
  const lf = String(t).replace(/\r\n/g, "\n");
  return lf.endsWith("\n") || lf === "" ? lf : `${lf}\n`;
};

export function mergeThreeWay({ ours, base, theirs, tmpRoot = projectTmpRoot(), fsLike = nodeFs }) {
  const dir = fsLike.mkdtempSync(nodePath.join(tmpRoot, "pd-merge-"));
  const p = (n) => nodePath.join(dir, n);
  const hadNl = /\n$/.test(String(ours));
  const restore = (t) => {
    const body = hadNl ? t : t.replace(/\n$/, "");
    return hasCrlf(ours) ? body.replace(/\n/g, "\r\n") : body;
  };
  try {
    fsLike.writeFileSync(p("ours"), prep(ours));
    fsLike.writeFileSync(p("base"), prep(base));
    fsLike.writeFileSync(p("theirs"), prep(theirs));
    const args = ["merge-file", "-p", "-L", "yours", "-L", "base", "-L", "upstream"];
    try {
      const content = rawGit([...args, p("ours"), p("base"), p("theirs")], dir);
      return { clean: true, content: restore(content) };
    } catch (e) {
      const conflicts = typeof e.status === "number" ? e.status : -1;
      if (conflicts > 0 && conflicts < 128 && typeof e.stdout === "string")
        return { clean: false, conflicts, content: restore(e.stdout) };
      return { clean: false, conflicts: -1, content: null, error: e.message };
    }
  } finally {
    try {
      fsLike.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* temp dir cleanup is best-effort */
    }
  }
}
