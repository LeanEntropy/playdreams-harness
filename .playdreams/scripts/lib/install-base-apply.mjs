import nodeFs from "node:fs";
import nodePath from "node:path";
import { settleChecks, settlePending } from "./base-advance.mjs";
import { execFileSync } from "./env-child.mjs";
import {
  baseVerdict,
  readBaseBlob,
  readBaseRecord,
  recordedScope,
  writeBaseRecord,
} from "./install-base.mjs";
import { createBaseResolver, mergeThreeWay } from "./install-base-content.mjs";
import { mergeParseError } from "./merge-parse-check.mjs";
import { containsTheirs, duplicatedBlocks } from "./merge-subsumed.mjs";
import { planPersonaOverlay } from "./persona-overlay-migrate.mjs";
import { projectTmpRoot } from "./project-tmp.mjs";

// MCP wiring: never settled by the subsumed check, however exact it looks.
const STAYS_MANUAL = new Set([".mcp.json"]);

// install()'s side of the per-file merge base: decide what a customized/unknown file gets
// (keep-local / take-upstream / clean merge / today's sidecar), note every recorded-scope file's
// resulting base, then write the base record and last-install.json once the loop is done.
// Never throws into install(): every failure degrades to "no base" — today's behaviour exactly.

export const LAST_INSTALL_REL = ".playdreams/var/state/last-install.json";

const readJson = (fsLike, p) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const gitDisabled = () => {
  throw new Error("git routes are off for a non-node filesystem");
};

// The pre-update provenance a legacy target (no base manifest yet) still carries. Read BEFORE the
// install loop: the loop overwrites template-manifest.json with the incoming version.
function readLegacy(fsLike, targetRoot) {
  const hv = readJson(fsLike, nodePath.join(targetRoot, ".playdreams", "harness-version.json"));
  const tm = readJson(fsLike, nodePath.join(targetRoot, ".playdreams", "template-manifest.json"));
  const version = typeof tm?.templateVersion === "string" ? tm.templateVersion : null;
  // hv is untracked: after a Git rollback it names a commit these files are not from.
  const moved = version && hv?.version && hv.version !== version;
  const commit = typeof hv?.commit === "string" && hv.commit && !moved ? hv.commit : null;
  return commit || version ? { commit, version } : null;
}

function sourceHead(sourceRoot, enabled) {
  if (!enabled) return null;
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: sourceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{7,64}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

export function createBaseApply({
  fsLike = nodeFs,
  sourceRoot,
  targetRoot,
  stockHashes,
  seedHashes,
  hash,
  inManagedHashScope,
}) {
  const realFs = fsLike === nodeFs;
  // A pending path whose sidecar the project deleted since the last run was resolved by hand: its
  // base moves to the upstream bytes BEFORE any decide (lib/base-advance.mjs settlePending).
  const settle = settlePending(
    readBaseRecord(targetRoot, { fsLike }),
    settleChecks(targetRoot, fsLike),
  );
  const record = settle.record;
  const legacy = record ? null : readLegacy(fsLike, targetRoot);
  let resolver = null;
  const resolve = (destRel, srcRel, theirs) => {
    try {
      resolver ??= createBaseResolver({
        targetRoot,
        sourceRoot,
        record,
        stockHashes: { ...(seedHashes ?? {}), ...(stockHashes ?? {}) },
        hash,
        fsLike,
        legacy,
        ...(realFs ? {} : { gitRunner: gitDisabled }),
      });
      return resolver.contentFor(destRel, srcRel, theirs);
    } catch {
      return null;
    }
  };
  const notes = new Map(); // destRel → { baseHash, baseText, diskHash }
  const written = new Map(); // destRel → hash of what this run wrote
  const pendingNew = new Map(); // destRel → { hash, text }: upstream bytes sidecar'd this run

  return {
    // Files the project resolved by hand since the last run (sidecar gone), now at their new base.
    handResolved: settle.settled,

    inScope: (srcRel) => recordedScope(srcRel, { inManagedHashScope, seedHashes }),

    // ours/theirs are the target and incoming texts (callers settle ours == theirs first).
    // → { verdict: keep-local | take-upstream | merged | conflict | none, content?, baseHash, baseText }
    decide(destRel, srcRel, ours, theirs) {
      const recorded = record?.files?.[destRel] ?? null;
      if (!recorded && !legacy) return { verdict: "none", baseHash: null, baseText: null };
      const oursHash = hash(ours);
      const theirsHash = hash(theirs);
      let baseText = null;
      let baseHash = recorded;
      if (!recorded) {
        baseText = resolve(destRel, srcRel, theirs);
        if (baseText == null) return { verdict: "none", baseHash: null, baseText: null };
        baseHash = hash(baseText);
      }
      const v = baseVerdict({ baseHash, oursHash, theirsHash });
      if (v === "keep-local" || v === "take-upstream") return { verdict: v, baseHash, baseText };
      baseText ??= resolve(destRel, srcRel, theirs);
      if (baseText == null) return { verdict: "none", baseHash, baseText: null };
      // A persona whose only edits are inserted body lines, meeting a role-layer upstream: the
      // edits move to the project overlay and agent.md takes upstream's file — BEFORE the merge,
      // which would otherwise keep them inline in the harness-owned file.
      const ov = planPersonaOverlay({
        fsLike,
        composeRoot: sourceRoot,
        overlayRoot: targetRoot,
        rel: destRel,
        ours,
        base: baseText,
        theirs,
      });
      if (ov) return { verdict: "overlay", content: theirs, ...ov, baseHash, baseText };
      // The project's file already holds every upstream hunk at its own location (a stale base
      // plus local patches): keep it, with theirs as the new base. Never writes the file.
      if (!STAYS_MANUAL.has(destRel) && containsTheirs({ ours, base: baseText, theirs }).ok)
        return { verdict: "keep-local", subsumed: true, baseHash, baseText };
      let m;
      try {
        m = mergeThreeWay({
          ours,
          base: baseText,
          theirs,
          // the merge scratch lives in the TARGET project (the source may be the shared update clone)
          tmpRoot: realFs ? projectTmpRoot(targetRoot) : undefined,
        });
      } catch {
        m = { clean: false };
      }
      // A clean merge that lands a block more often than either side has it (one block applied
      // twice) is a conflict: never land a duplicated block.
      if (
        m.clean &&
        typeof m.content === "string" &&
        !duplicatedBlocks({ merged: m.content, ours, theirs }).length
      ) {
        // A textually clean merge is not a valid file: a merged JS/JSON result that does not parse
        // (e.g. the same import added on both sides at different lines) falls to the sidecar.
        const parseError = mergeParseError({
          rel: destRel,
          merged: m.content,
          ours,
          theirs,
          root: targetRoot,
          fsLike,
          tmpRoot: realFs ? projectTmpRoot(targetRoot) : undefined,
        });
        if (parseError) return { verdict: "conflict", parseError, baseHash, baseText };
        return { verdict: "merged", content: m.content, baseHash, baseText };
      }
      return { verdict: "conflict", baseHash, baseText };
    },

    // An old release's bytes that are NOT what the last update left here: the project put them there.
    choseOld(destRel, ours) {
      const h = record?.files?.[destRel];
      return typeof h === "string" && h !== hash(String(ours));
    },

    // The base this file carries into the record after this run, and its on-disk hash then.
    note(destRel, { baseHash, baseText = null, diskHash }) {
      if (baseHash) notes.set(destRel, { baseHash, baseText, diskHash });
    },

    // lib/sidecar-write.mjs `register`: the upstream bytes a sidecar carries, pending resolution.
    registerPending(destRel, theirs) {
      pendingNew.set(String(destRel).replaceAll("\\", "/"), { hash: hash(theirs), text: theirs });
    },

    wrote(destRel, text) {
      written.set(String(destRel).replaceAll("\\", "/"), hash(String(text)));
    },

    // Writes the base record + last-install.json. Returns an error message, or null.
    finalize({ version }) {
      try {
        const files = {};
        // The installer finalizes before --prune runs. Keep the previous projector's
        // evidence until that file disappears, without adopting any local edits.
        for (const [rel, stored] of Object.entries(record?.files ?? {})) {
          if (
            /^\.claude\/(skills|agents|contexts)\//.test(rel) &&
            !rel.split("/").includes("..") &&
            fsLike.existsSync(nodePath.join(targetRoot, rel))
          )
            files[rel] = stored;
        }
        const blobs = new Map();
        for (const [rel, n] of notes) {
          files[rel] = n.baseHash;
          if (n.diskHash === n.baseHash || blobs.has(n.baseHash)) continue;
          const text = n.baseText ?? readBaseBlob(targetRoot, n.baseHash, { fsLike });
          if (text != null && hash(text) === n.baseHash) blobs.set(n.baseHash, text);
        }
        // Pending: this run's sidecars, plus any earlier entry for a path this run did not touch.
        const pending = {};
        for (const [rel, h] of Object.entries(record?.pending ?? {}))
          if (!notes.has(rel)) pending[rel] = h;
        for (const [rel, p] of pendingNew) {
          pending[rel] = p.hash;
          blobs.set(p.hash, p.text);
        }
        writeBaseRecord(
          targetRoot,
          {
            version: version ?? null,
            commit: sourceHead(sourceRoot, realFs),
            files,
            blobs,
            pending,
          },
          { fsLike },
        );
        const last = nodePath.join(targetRoot, LAST_INSTALL_REL);
        fsLike.mkdirSync(nodePath.dirname(last), { recursive: true });
        const sortedWritten = Object.fromEntries([...written].sort(([a], [b]) => (a < b ? -1 : 1)));
        fsLike.writeFileSync(
          last,
          `${JSON.stringify({ at: new Date().toISOString(), written: sortedWritten }, null, 2)}\n`,
        );
        return null;
      } catch (e) {
        return e?.message ?? String(e);
      }
    },
  };
}
