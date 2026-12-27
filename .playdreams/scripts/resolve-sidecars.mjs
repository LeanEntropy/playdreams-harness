#!/usr/bin/env node
import "./lib/script-run.mjs";
// Resolve the <file>.harness-new sidecars an update leaves behind as an exact 3-WAY MERGE.
// Never a heuristic guess: with a real merge base B (the harness bytes the project last installed),
// the project file O and the incoming T, the decision is exact:
//
//   B == T            -> KEEP_LOCAL  upstream never changed it; the whole diff is the project's
//   B == O            -> ADOPT       the project never touched it; the whole diff is upstream's
//   merge-file clean  -> MERGED      both moved, disjointly
//   conflicts         -> MERGE       the only residue that needs judgment
//   no base           -> MERGE       fail closed; never substitute a guess
//
// Base acquisition + the merge itself live in resolve-sidecars-git.mjs, including why a candidate
// base is validated against stock-hashes.json before it is believed.
//
// Dry-run is the default. --apply-safe executes only the exact verdicts and leaves the residue.

import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  hashContent,
  MANAGED_HASH_SCOPES,
  resolveDest,
  SEED_HASHES_PATH,
  STOCK_HASHES_PATH,
} from "./install-into.mjs";
import {
  handResolvedLines,
  markResolved,
  settleChecks,
  settleOnDisk,
  settlePending,
  sourceRelFor,
} from "./lib/base-advance.mjs";
import { isBinaryPath } from "./lib/binary-files.mjs";
import { isDotenv, isEnvExample, mergeEnvExample } from "./lib/env-example-merge.mjs";
import { harnessCacheDir, userHome } from "./lib/harness-cache.mjs";
import { holdIncompatible } from "./lib/import-group.mjs";
import { readBaseRecord, updateBaseRecord } from "./lib/install-base.mjs";
import { holdGroupLeads } from "./lib/install-file-groups.mjs";
import { mergeParseError, refusedEvidence } from "./lib/merge-parse-check.mjs";
import { containsTheirs, duplicatedBlocks } from "./lib/merge-subsumed.mjs";
import { holdMovingRows } from "./lib/moving-groups.mjs";
import { planPersonaOverlay } from "./lib/persona-overlay-migrate.mjs";
import { holdBrokenPersonas } from "./lib/persona-resolve-guard.mjs";
import { sameCode } from "./lib/same-code.mjs";
import { dirtyPaths, updateOwnedDirty } from "./lib/update-clean-tree.mjs";
import { regenerateAfterMerge } from "./lib/update-held.mjs";
import {
  findProjectBaseRev,
  gitOut,
  MANIFEST_REL,
  mergeThreeWay,
  nameClashEvidence,
  resolveBase,
  SIDECAR_SUFFIX,
  trackedSidecars,
} from "./resolve-sidecars-git.mjs";
import { decideMerge } from "./resolve-sidecars-json.mjs";

export const MCP_JSON_REL = ".mcp.json";
const PLAN_REL = ".playdreams/var/state/resolve-plan.json";

export { findProjectBaseRev, MANIFEST_REL, mergeThreeWay, SIDECAR_SUFFIX, trackedSidecars };

// Files that ALWAYS land in the manual residue, whatever the verdict says.
export function neverAutoReason(rel) {
  const p = String(rel).replaceAll("\\", "/");
  if (/(^|\/)\.env($|\.)/.test(p)) return "an .env file — never resolved automatically";
  if (p === MCP_JSON_REL)
    return "resolve with: node .playdreams/scripts/mcp-resolve.mjs (then --apply)";
  return null;
}

// --- pure decision ---

const V = (verdict, confidence, evidence, extra) => ({ verdict, confidence, evidence, ...extra });

// The rows that need no merge. Returns null when a 3-way merge is required.
export function exactVerdict({ rel, ours, theirs, base = null }) {
  const hO = hashContent(ours);
  const hT = hashContent(theirs);
  if (hO === hT) return V("NOOP", "exact", "sidecar is identical to your file (modulo BOM/CRLF)");
  if (base != null) {
    const hB = hashContent(base);
    if (hB === hT)
      return V(
        "KEEP_LOCAL",
        "exact",
        "upstream did not change this file since your base — the whole diff is yours",
      );
    if (hB === hO)
      return V(
        "ADOPT",
        "exact",
        "your file is unchanged since your base — the whole diff is upstream's",
      );
  }
  if (sameCode(ours, theirs, rel))
    return V(
      "ADOPT",
      "high",
      "differs from upstream only in whitespace/blank lines — adopting loses no semantics",
    );
  if (base == null)
    return V(
      "MERGE",
      "exact",
      "no merge base could be established — resolve by hand (fail closed)",
    );
  return null;
}

const reportPaths = (r) =>
  [
    ...(r?.customizedSeeds ?? []),
    ...(r?.customizedManaged ?? []),
    ...(r?.unknownManaged ?? []),
    // Held back with another file, possibly under dist/, which the walk below never enters.
    ...(r?.heldWithDependency ?? []).map((h) => h?.file ?? ""),
  ].map((p) => String(p).replaceAll("\\", "/"));

export function classOf(rel, report) {
  const has = (k) => (report?.[k] ?? []).some((p) => String(p).replaceAll("\\", "/") === rel);
  if (has("formattingOnly")) return "formattingOnly";
  if (has("customizedManaged")) return "customizedManaged";
  if (has("unknownManaged")) return "unknownManaged";
  if (has("customizedSeeds")) return "customizedSeed";
  return "unclassified";
}

// --- discovery ---

function walkSidecars(fsLike, root, rel, out, depth = 0) {
  let entries;
  try {
    entries = fsLike.readdirSync(nodePath.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (depth < 8) walkSidecars(fsLike, root, childRel, out, depth + 1);
    } else if (e.name.endsWith(SIDECAR_SUFFIX)) out.add(childRel);
  }
}

// The managed scopes cover every path install() can sidecar; the root readdir covers the top-level
// seeds (.mcp.json, .env.example); the update report covers a game-facing seed shifted into gameDir.
export function findSidecars({ fsLike = nodeFs, root, report = null, gameDir = "." }) {
  const found = new Set();
  for (const d of MANAGED_HASH_SCOPES) walkSidecars(fsLike, root, d.replace(/\/+$/, ""), found);
  try {
    for (const e of fsLike.readdirSync(root, { withFileTypes: true }))
      if (!e.isDirectory() && e.name.endsWith(SIDECAR_SUFFIX)) found.add(e.name);
  } catch {
    /* unreadable root — the scoped walk above still applies */
  }
  for (const rel of reportPaths(report)) {
    const dest = resolveDest(rel, gameDir) + SIDECAR_SUFFIX;
    if (fsLike.existsSync(nodePath.join(root, dest))) found.add(dest);
  }
  return [...found]
    .map((s) => ({ sidecar: s, file: s.slice(0, -SIDECAR_SUFFIX.length) }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}

// --- planning ---

export function planSidecars({
  fsLike = nodeFs,
  root,
  gitRunner = gitOut,
  report = null,
  stockHashes = null,
  gameDir = ".",
  currentVersion = null,
  previousVersion = null,
  previousCommit = null,
  upstreamDir = null,
  mergeFn = mergeThreeWay,
} = {}) {
  const entries = [];
  const fetchState = { done: false, ok: false };
  const rev = findProjectBaseRev({ gitRunner, cwd: root, currentVersion, previousVersion });
  const tracked = trackedSidecars({ gitRunner, cwd: root });
  const onDisk = findSidecars({ fsLike, root, report, gameDir });
  // Hand resolutions first (lib/base-advance.mjs): a pending path whose sidecar is gone is at its
  // upstream base. In memory here; runResolveSidecars persists it on --apply-safe.
  const settle = settlePending(readBaseRecord(root, { fsLike }), settleChecks(root, fsLike));
  const record = settle.record;
  const heldNew = new Set(
    (report?.heldWithDependency ?? []).map((h) => String(h?.file ?? "").replaceAll("\\", "/")),
  );
  // Upstream keeps a game-facing seed at another path than the project (install's resolveDest).
  const seeds = readJson(fsLike, nodePath.join(root, SEED_HASHES_PATH));
  const candidates = Object.keys({ ...stockHashes, ...seeds });
  const read = (rel) => {
    try {
      return String(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
    } catch {
      return null;
    }
  };
  for (const { file, sidecar } of onDisk) {
    const row = { file, sidecar, class: classOf(file, report), tracked: tracked.has(sidecar) };
    // A dotenv file that is not an example (.env, .env.local, .env.publisher): never even read.
    if (isDotenv(file) && !isEnvExample(file)) {
      const why = neverAutoReason(file);
      entries.push({ ...row, ...V("MERGE", "none", why), base: null, auto: false, neverAuto: why });
      continue;
    }
    const theirs = read(sidecar);
    const ours = read(file);
    // A NEW file the update held back with its dependency (lib/install-held-group.mjs): nothing of
    // the project's is there to lose, so it lands — together with its dependency, or not at all.
    if (ours == null && theirs != null && heldNew.has(file)) {
      entries.push({
        ...row,
        ...V("ADOPT", "exact", "a new file held back with its dependency — lands with it"),
        base: null,
        auto: true,
      });
      continue;
    }
    // Decoded text hides a binary's changes, and no merge exists: equal bytes, or the user picks.
    if (theirs != null && ours != null && isBinaryPath(file)) {
      const bytes = (rel) => Buffer.from(fsLike.readFileSync(nodePath.join(root, rel)));
      const same = bytes(file).equals(bytes(sidecar));
      const d = same
        ? V("NOOP", "exact", "identical to upstream")
        : V("MERGE", "none", "a binary file cannot be merged: keep yours or adopt the new one");
      entries.push({ ...row, ...d, base: null, auto: same });
      continue;
    }
    if (theirs == null || ours == null) {
      const why =
        ours == null ? "no file beside the sidecar — copy it in by hand" : "unreadable sidecar";
      entries.push({ ...row, ...V("MERGE", "none", why), base: null, auto: false });
      continue;
    }
    const { base, route, clash } = resolveBase({
      gitRunner,
      dir: upstreamDir,
      commit: previousCommit,
      cwd: root,
      rev,
      rel: file,
      srcRel: sourceRelFor(file, { candidates, resolveDest, gameDir }),
      fetchState,
      record,
      ours,
      fsLike,
      theirs,
      stockHashes,
    });
    // Line merge, then (for JSON) a key-path merge; with no base, settings.json alone may still
    // resolve by structural subsumption. Whatever is left names its conflicting hunks / key paths.
    let d = exactVerdict({ rel: file, ours, theirs, base });
    // Before any merge: the file may already hold every upstream hunk at its own location (a
    // stale base plus local patches). Location-anchored and fail-closed (lib/merge-subsumed.mjs).
    // A persona whose only edits are inserted body lines, meeting a role-layer upstream: the edits
    // move to the project overlay, agent.md takes upstream's (lib/persona-overlay-migrate.mjs).
    const ov =
      !d && base != null
        ? planPersonaOverlay({
            fsLike,
            composeRoot: root,
            overlayRoot: root,
            rel: file,
            ours,
            base,
            theirs,
          })
        : null;
    if (ov)
      d = V(
        "OVERLAY",
        "overlay",
        `your ${ov.kept} inserted block(s) move to ${ov.overlayRel}; agent.md takes upstream's role layer`,
        { overlay: ov.overlay, overlayRel: ov.overlayRel, overlayChanged: ov.changed },
      );
    const sub = !d && base != null ? containsTheirs({ ours, base, theirs }) : null;
    if (sub?.ok)
      d = V(
        "KEEP_LOCAL",
        "subsumed",
        `your file already contains every upstream change since your base (${sub.hunks} hunks)`,
      );
    if (clash && d?.verdict === "MERGE") d = V("MERGE", "exact", nameClashEvidence(file));
    else if (!d || (d.verdict === "MERGE" && base == null))
      d = decideMerge({ rel: file, ours, base, theirs, mergeFn }) ?? d;
    if (d?.verdict === "MERGED" && duplicatedBlocks({ merged: d.merged, ours, theirs }).length)
      d = V(
        "MERGE",
        "exact",
        "the clean merge would land a block twice (both sides added it) — resolve by hand",
      );
    // A textually clean merge is not a valid file (both sides adding the same import at different
    // lines is a duplicate binding): a merged JS/JSON result must parse before it may land.
    const parseErr =
      d?.verdict === "MERGED"
        ? mergeParseError({ rel: file, merged: d.merged, ours, theirs, root, fsLike })
        : null;
    if (parseErr) d = V("MERGE", "exact", refusedEvidence(parseErr), { parseError: parseErr });
    // NOOP and an exact KEEP_LOCAL override never-auto ON PURPOSE: a sidecar identical to the file
    // beside it, or one upstream never changed since your base, carries nothing your file lacks, so
    // removing it cannot lose a customization — not even for .env*. Only the
    // sidecar goes; your file is never written. ADOPT / MERGED stay blocked.
    // A dotenv EXAMPLE whose only upstream change is new keys: those land, names only reported.
    if (isEnvExample(file) && ["MERGE", "MERGED"].includes(d?.verdict) && base != null) {
      const m = mergeEnvExample({ ours, base, theirs });
      if (m)
        d = V("MERGED", "keys-added", `added ${m.keys.length} new key(s): ${m.keys.join(", ")}`, {
          merged: m.text,
        });
    }
    // keys-added is the one verdict exempt from the .env never-auto rule.
    const riskFree =
      d.verdict === "NOOP" ||
      (d.verdict === "KEEP_LOCAL" && d.confidence === "exact") ||
      (d.verdict === "MERGED" && d.confidence === "keys-added");
    const blocked = riskFree ? null : neverAutoReason(file);
    entries.push({
      ...row,
      ...d,
      base: route,
      auto: !blocked && d.verdict !== "MERGE",
      ...(blocked ? { neverAuto: blocked } : {}),
      ...(clash && d.verdict === "MERGE" ? { clash: true } : {}),
    });
    // For the updater's questions; not enumerable, so the plan file stays small.
    Object.defineProperty(entries.at(-1), "baseText", { value: base });
  }
  holdImporterGroups(entries, read);
  holdGroupLeads(entries, report?.heldWithDependency);
  const incoming = (e) => (e.verdict === "MERGED" ? e.merged : read(e.sidecar));
  const textAfter = (rel) => {
    const e = entries.find((x) => x.file === rel);
    return e?.auto && ["ADOPT", "MERGED"].includes(e.verdict) ? incoming(e) : read(rel);
  };
  if (holdMovingRows(entries, report?.heldWithDependency, { textAfter, incoming }))
    holdImporterGroups(entries, read);
  holdBrokenPersonas(entries, read, { fsLike, root });
  const counts = {};
  for (const e of entries) counts[e.verdict] = (counts[e.verdict] ?? 0) + 1;
  return {
    at: new Date().toISOString(),
    version: currentVersion,
    base: { rev, previousCommit, previousVersion, upstreamDir },
    counts,
    residue: entries.filter((e) => !e.auto).map((e) => e.file),
    residueDetail: entries
      .filter((e) => !e.auto)
      .map((e) => ({ file: e.file, why: e.neverAuto ?? e.evidence })),
    // Tracked in git but NOT on disk: a sidecar an earlier update committed and a later one
    // deleted. Nothing here can resolve it — it needs a commit — so it is reported, never touched.
    ghostTracked: [...tracked].filter((p) => !onDisk.some((s) => s.sidecar === p)).sort(),
    handResolved: settle.settled,
    entries,
  };
}

// Dependent sidecars land together or not at all (lib/import-group.mjs): a row that would land a new
// version importing what a row left at the project's version lacks goes back to the residue.
function holdImporterGroups(entries, read) {
  const lands = (e) => e.auto && (e.verdict === "ADOPT" || e.verdict === "MERGED");
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const proposals = new Map();
  for (const e of entries)
    if (lands(e)) proposals.set(e.file, e.verdict === "MERGED" ? e.merged : read(e.sidecar));
  const heldBack = new Set(entries.filter((e) => !lands(e)).map((e) => e.file));
  for (const [file, h] of holdIncompatible({ proposals, current: read, heldBack })) {
    Object.assign(byFile.get(file), {
      verdict: "MERGE",
      confidence: "exact",
      evidence: `held with its dependency: the new version needs ${h.missing.join(", ")}, but ${h.dependsOn.join(", ")} stays at your version — resolve that first, then adopt both together`,
      auto: false,
    });
  }
}

// --- apply ---

// Removing a sidecar is the cleanup this whole feature exists for, but a TRACKED sidecar's removal
// shows up as a deletion in the user's next commit — so it is named in the result, never silent.
// A project FILE is only ever written, never deleted.
export function applyPlan({ fsLike = nodeFs, root, plan }) {
  const applied = [];
  const removedTracked = [];
  for (const e of plan.entries) {
    if (!e.auto) continue;
    const side = nodePath.join(root, e.sidecar);
    const abs = nodePath.join(root, e.file);
    if (e.verdict === "ADOPT") fsLike.writeFileSync(abs, fsLike.readFileSync(side));
    else if (e.verdict === "MERGED") fsLike.writeFileSync(abs, e.merged);
    else if (e.verdict === "OVERLAY") {
      if (e.overlayChanged) {
        const ov = nodePath.join(root, e.overlayRel);
        fsLike.mkdirSync(nodePath.dirname(ov), { recursive: true });
        fsLike.writeFileSync(ov, e.overlay);
      }
      fsLike.writeFileSync(abs, fsLike.readFileSync(side));
    }
    fsLike.rmSync(side, { force: true });
    if (e.tracked) removedTracked.push(e.sidecar);
    applied.push({ file: e.file, verdict: e.verdict, confidence: e.confidence });
  }
  return { applied, removedTracked };
}

// --- CLI ---

const readJson = (fsLike, p) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

export function renderPlan(plan, { apply }) {
  const n = plan.entries.length;
  const c = (k) => plan.counts[k] ?? 0;
  const shortRev = (r) => (r ? String(r).slice(0, 8) : null);
  const lines = [
    apply
      ? `[resolve-sidecars] APPLY-SAFE — ${n} sidecar(s); exact verdicts land, the residue is left for you:`
      : `[resolve-sidecars] DRY RUN — ${n} sidecar(s), nothing written:`,
    `  SUMMARY: ${c("ADOPT")} adopt, ${c("KEEP_LOCAL")} keep-local, ${c("MERGED")} merged, ${c("NOOP")} no-op, ${c("MERGE")} manual.` +
      `  base: project-git ${shortRev(plan.base.rev) ?? "unavailable"}` +
      `${plan.base.previousCommit ? `, upstream ${shortRev(plan.base.previousCommit)}` : ""}`,
  ];
  for (const e of plan.entries) {
    lines.push(
      `  ${e.auto ? "[V]" : "[X]"} ${e.verdict.padEnd(10)} ${e.file}  (${e.class}, base: ${e.base ?? "none"})`,
      `        ${e.evidence}`,
    );
    if (e.neverAuto) lines.push(`        NEVER-AUTO: ${e.neverAuto}`);
    if (e.tracked)
      lines.push(
        `        TRACKED IN GIT — ${e.auto ? "removing it will show as a deletion in your next commit" : "commit its removal once you have resolved it"}`,
      );
  }
  if (plan.residue.length) {
    lines.push(`  RESIDUE (${plan.residue.length}) needing your judgment — why each is left:`);
    for (const r of plan.residueDetail ?? plan.residue.map((file) => ({ file, why: "" })))
      lines.push(`    - ${r.file}${r.why ? `: ${r.why}` : ""}`);
  }
  if (plan.ghostTracked?.length)
    lines.push(
      `  STALE TRACKED (${plan.ghostTracked.length}) — committed by an earlier update, already gone from disk: ${plan.ghostTracked.join(", ")}`,
      "        nothing to resolve; commit the deletion (git rm --cached <path>) and add *.harness-new to .gitignore.",
    );
  return lines;
}

// The upstream clone the base route reads when --upstream is not given: the recorded local source
// when it is a git checkout, else the updater's own cache clone. Without this the upstream route
// is dead in every normal run (the updater never passes --upstream).
export function defaultUpstreamDir({ root, recorded, fsLike = nodeFs, homeDir = userHome() }) {
  const isClone = (d) => {
    try {
      return Boolean(d) && fsLike.existsSync(nodePath.join(d, ".git"));
    } catch {
      return false;
    }
  };
  const src = recorded?.source;
  if (typeof src === "string" && src && !/^[a-z][a-z0-9+.-]*:\/\/|^[^/\\]+@[^/\\]+:/i.test(src)) {
    const dir = nodePath.resolve(root, src);
    if (isClone(dir)) return dir;
  }
  const cache = homeDir ? harnessCacheDir(homeDir) : null;
  return isClone(cache) ? cache : null;
}

// What each applied row's file now has as its base: what upstream ships (the sidecar). Read BEFORE
// applyPlan removes the sidecars. The blob is kept unless the file on disk IS that base (ADOPT, and
// NOOP, whose file already equals the sidecar).
function baseUpdates({ fsLike, root, plan }) {
  const updates = new Map();
  for (const e of plan.entries) {
    if (!e.auto || !["ADOPT", "MERGED", "KEEP_LOCAL", "NOOP", "OVERLAY"].includes(e.verdict))
      continue;
    if (isBinaryPath(e.file)) continue; // a binary has no merge base
    try {
      const theirs = String(fsLike.readFileSync(nodePath.join(root, e.sidecar), "utf8"));
      updates.set(e.file, {
        hash: hashContent(theirs),
        text: ["ADOPT", "NOOP", "OVERLAY"].includes(e.verdict) ? null : theirs,
      });
    } catch {
      /* unreadable sidecar — its base simply stays where it was */
    }
  }
  return updates;
}

const GHOST_FIX =
  "  commit the deletion (git rm --cached <path>) and add *.harness-new to .gitignore.";

export function runResolveSidecars({
  root,
  argv = [],
  out = process.stdout,
  fsLike = nodeFs,
  gitRunner = gitOut,
  requireClean = true,
  previousCommit = null,
  previousVersion = null,
  upstreamDir = null,
  homeDir = userHome(),
} = {}) {
  const w = (s) => out.write(`${s}\n`);
  const apply = argv.includes("--apply-safe");
  const force = argv.includes("--force");
  const J = (p) => nodePath.join(root, p);
  const recorded = readJson(fsLike, J(".playdreams/harness-version.json"));
  upstreamDir ??= defaultUpstreamDir({ root, recorded, fsLike, homeDir });
  const cfg = readJson(fsLike, J(".playdreams/config.json"));
  const gameDir = typeof cfg?.gameDir === "string" && cfg.gameDir.trim() ? cfg.gameDir : ".";
  const stockHashes = readJson(fsLike, J(STOCK_HASHES_PATH));
  // --mark-resolved <path>...: a standalone mode — the project says these are resolved by hand.
  const mark = argv.indexOf("--mark-resolved");
  if (mark >= 0) {
    const rest = argv.slice(mark + 1);
    const end = rest.findIndex((a) => a.startsWith("--"));
    const paths = end < 0 ? rest : rest.slice(0, end);
    if (!paths.length) {
      w("[resolve-sidecars] --mark-resolved needs at least one path.");
      return { ok: false, marked: [] };
    }
    const res = markResolved(root, paths, {
      fsLike,
      hash: hashContent,
      upstreamDir,
      gitRunner,
      stockHashes,
      seedHashes: readJson(fsLike, J(SEED_HASHES_PATH)),
      gameDir,
      resolveDest,
      tracked: trackedSidecars({ gitRunner, cwd: root }),
    });
    for (const l of res.lines) w(l);
    return { ok: res.refused.length === 0, marked: res.resolved, refused: res.refused };
  }
  const plan = planSidecars({
    fsLike,
    root,
    gitRunner,
    report: readJson(fsLike, J(".playdreams/var/state/update-report.json")),
    stockHashes,
    gameDir,
    currentVersion: readJson(fsLike, J(MANIFEST_REL))?.templateVersion ?? null,
    previousVersion: previousVersion ?? recorded?.previousVersion ?? null,
    previousCommit: previousCommit ?? recorded?.previousCommit ?? null,
    upstreamDir,
  });
  // Hand resolutions (sidecar deleted) are recorded only by an apply; a dry run names them.
  const hand = plan.handResolved ?? [];
  const recordHand = () => {
    if (!hand.length) return [];
    try {
      settleOnDisk(root, { fsLike });
    } catch (e) {
      w(`[resolve-sidecars] WARNING: could not record hand resolutions (${e.message}).`);
      return [];
    }
    for (const l of handResolvedLines(hand)) w(l);
    return hand.map((file) => ({ file, verdict: "HAND_RESOLVED" }));
  };
  if (!apply && hand.length)
    w(
      `[resolve-sidecars] ${hand.length} hand-resolved file(s) (sidecar gone) will be recorded on --apply-safe: ${hand.join(", ")}`,
    );
  if (!plan.entries.length) {
    if (apply) {
      const appliedFiles = recordHand();
      if (appliedFiles.length) return { ok: true, applied: true, plan, appliedFiles };
    }
    w("[resolve-sidecars] nothing to resolve — no .harness-new sidecars found.");
    if (plan.ghostTracked.length)
      w(
        `[resolve-sidecars] but git still TRACKS ${plan.ghostTracked.length} deleted sidecar(s) from an earlier update: ${plan.ghostTracked.join(", ")}\n${GHOST_FIX}`,
      );
    return { ok: true, noop: true, plan };
  }
  for (const line of renderPlan(plan, { apply })) w(line);
  try {
    fsLike.mkdirSync(nodePath.dirname(J(PLAN_REL)), { recursive: true });
    fsLike.writeFileSync(J(PLAN_REL), `${JSON.stringify(plan, null, 2)}\n`);
  } catch {
    /* the plan file is a convenience, never a gate */
  }
  if (!apply) {
    w("[resolve-sidecars] run again with --apply-safe to land the exact verdicts.");
    return { ok: true, applied: false, plan };
  }
  if (requireClean && !force) {
    // Only a FOREIGN change blocks: the dirt the update itself made (install-written files whose
    // bytes are unchanged, telemetry logs, sidecars, the base record, the generated layer) does not.
    let foreign = [];
    try {
      const status = gitRunner(["status", "--porcelain", "--untracked-files=all"], root);
      foreign = updateOwnedDirty({
        root,
        paths: dirtyPaths(status),
        hash: hashContent,
        fsLike,
      }).foreign;
    } catch {
      w("[resolve-sidecars] WARNING: not a git repo — this apply will not be easily reversible.");
    }
    if (foreign.length) {
      const more = foreign.length > 10 ? ` (+${foreign.length - 10} more)` : "";
      w(
        "[resolve-sidecars] BLOCKED: commit or stash first so the apply is one reviewable diff, or re-run with --force.",
      );
      w(`  changes this update did not make: ${foreign.slice(0, 10).join(", ")}${more}`);
      return { ok: false, applied: false, plan };
    }
  }
  const updates = baseUpdates({ fsLike, root, plan });
  const { applied, removedTracked } = applyPlan({ fsLike, root, plan });
  try {
    updateBaseRecord(root, updates, {
      fsLike,
      version: plan.version,
      commit: recorded?.commit ?? null,
    });
  } catch (e) {
    w(`[resolve-sidecars] WARNING: could not update the install-base record (${e.message}).`);
  }
  applied.push(...recordHand());
  w(
    `[resolve-sidecars] applied ${applied.length}; ${plan.residue.length} left for you to resolve by hand.`,
  );
  if (removedTracked.length)
    w(
      `[resolve-sidecars] NOTE: ${removedTracked.length} of the removed sidecar(s) were TRACKED in git and will appear as deletions in your next commit: ${removedTracked.join(", ")}`,
    );
  return { ok: true, applied: true, plan, appliedFiles: applied, removedTracked };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k) => {
    const i = argv.findIndex((a) => a === k || a.startsWith(`${k}=`));
    if (i < 0) return null;
    return argv[i].includes("=") ? argv[i].split("=").slice(1).join("=") : argv[i + 1];
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "usage: resolve-sidecars.mjs [--apply-safe] [--force] [--root <dir>] [--upstream <harness clone>]",
        "       resolve-sidecars.mjs --mark-resolved <path>... [--root <dir>] [--upstream <harness clone>]",
        "  (default)      print the resolve plan; write nothing",
        "  --apply-safe   land only the exact verdicts (ADOPT / KEEP_LOCAL / clean MERGED / NOOP)",
        "                 and record files you resolved by hand (merged, then deleted the sidecar)",
        "  --force        apply even on a dirty tree",
        "  --mark-resolved <path>...",
        "                 you resolved these files by hand: move each one's merge base to the",
        "                 upstream version (from its sidecar, the pending record, or the upstream",
        "                 clone). Removes a remaining sidecar; refuses a file with conflict markers.",
        "                 Repairs the base of a file resolved by hand before v1.193.3.",
      ].join("\n"),
    );
    process.exit(0);
  }
  const root = nodePath.resolve(
    opt("--root") || nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "..", ".."),
  );
  try {
    const res = runResolveSidecars({ root, argv, upstreamDir: opt("--upstream") });
    // Here, not in runResolveSidecars: an update that merges regenerates by itself at its end.
    regenerateAfterMerge(root, res.marked ?? (res.appliedFiles ?? []).map((a) => a.file));
    process.exit(res.ok ? 0 : 1);
  } catch (e) {
    process.stderr.write(`[resolve-sidecars] ${e.message}\n`);
    process.exit(1);
  }
}
