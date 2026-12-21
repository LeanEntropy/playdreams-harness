// build-verify-run — the two calls an export makes (preExport before Godot, postExport after), the
// record they write and the lines they print. build-verify.mjs is the CLI and the exporters' hook.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveGameRoot, resolveProjectEngine } from "../game-dir.mjs";
import { snapshot, snapshotDiff } from "./build-snapshot.mjs";
import { verifyBuild } from "./build-verify-core.mjs";
import {
  appendBuildRecord,
  LABELS,
  readBuildRecords,
  readCache,
  writeCache,
} from "./build-verify-store.mjs";
import { listFiles } from "./feature-contract-store.mjs";
import { eventsRoot, readEvents } from "./feature-events-store.mjs";
import { harnessRoot } from "./repo-root.mjs";

export const TAG = "[build-verify]";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** sha256 of a file, or of a directory tree (sorted `path\0sha\n` lines; the iOS Xcode project). */
export function artifactSha(p) {
  if (!statSync(p).isDirectory()) return sha256(readFileSync(p));
  const lines = listFiles(p)
    .sort()
    .map((f) => `${f}\0${sha256(readFileSync(join(p, f)))}\n`)
    .join("");
  return sha256(lines);
}

async function defaultRunCheck(ctx, contract, checkId) {
  const { runChecks } = await import("./feature-checks-core.mjs");
  const runCaptureFn = ctx.runCaptureFn ?? (await import("../run-capture.mjs")).runCapture;
  const runSmokeFn = ctx.runSmokeFn ?? (await import("../run-smoke.mjs")).runSmoke;
  const r = await runChecks({
    root: ctx.root,
    projectDir: ctx.projectDir,
    contract,
    events: ctx.events,
    checkId,
    engine: ctx.engine,
    godotBin: ctx.godotBin,
    runCaptureFn,
    runSmokeFn,
    userDirFn: ctx.userDirFn,
  });
  return r.results[0];
}

/**
 * Verify before the export. opts: { root, projectDir, distribution, release, track, godotBin,
 * deps: { runCheck, git, now, dispatchRows, lockOpts } }. Returns { state, refused, record, lines }.
 */
export async function preExport(opts) {
  const root = harnessRoot(opts.root);
  const projectDir = opts.projectDir ?? resolveGameRoot(root);
  const d = opts.deps ?? {};
  const startedAt = (d.now ?? (() => new Date().toISOString()))();
  const engine = d.engine ?? resolveProjectEngine(root) ?? "godot";
  const events = readEvents(eventsRoot(root));
  const ctx = {
    root,
    projectDir,
    events,
    engine,
    godotBin: opts.godotBin ?? process.env.GODOT_BIN ?? "godot",
    runCaptureFn: d.runCaptureFn,
    runSmokeFn: d.runSmokeFn,
    userDirFn: d.userDirFn,
  };
  const runCheck = d.runCheck ?? ((c, id) => defaultRunCheck(ctx, c, id));
  const snap = snapshot(projectDir, d);
  const records = readBuildRecords(root);
  const body = await verifyBuild({
    root,
    projectDir,
    snap,
    events,
    release: opts.release ?? null,
    startedAt,
    records,
    engine,
    runCheck: (c, id) => (engine === "godot" ? runCheck(c, id) : unsupported(engine, id)),
    cache: readCache(root),
    git: d.git,
    dispatchRows: d.dispatchRows,
  });
  if (Object.keys(body.newCache).length) {
    writeCache(root, body.newCache, d.lockOpts);
    // Checks ran: they must not have written into the game dir (that would move the snapshot).
    const moved = snapshotDiff(snap, snapshot(projectDir, d));
    if (moved.length) {
      body.ok = false;
      body.failures.push(
        `the game dir changed while the checks ran (gitignore check outputs): ${moved.slice(0, 10).join(", ")}`,
      );
    }
  }
  const state = {
    buildId: `b-${startedAt.replace(/\D/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`,
    startedAt,
    root,
    projectDir,
    distribution: !!opts.distribution,
    release: opts.release ?? null,
    track: opts.track ?? null,
    engine,
    snap,
    body,
    deps: d,
  };
  if (state.distribution && !body.ok) {
    const record = appendBuildRecord(root, toRecord(state, body.failures, null), d.lockOpts);
    return { state, refused: true, record, lines: summary(record) };
  }
  return { state, refused: false, record: null, lines: summary(toRecord(state, body.failures)) };
}

const unsupported = (engine, id) => ({
  status: "unverifiable",
  reason: `unsupported: ${engine} has no feature-check runner (Godot only)`,
  digest: null,
  check: id,
});

function toRecord(s, failures, artifact = null, post = null) {
  const b = s.body;
  const label = s.distribution
    ? failures.length
      ? LABELS.refused
      : LABELS.distribution
    : LABELS.diagnostic;
  return {
    buildId: s.buildId,
    at: s.startedAt,
    release: s.release,
    track: s.track,
    label,
    engine: s.engine,
    commit: s.snap.commit,
    dirty: s.snap.dirty,
    dirtyPaths: s.snap.dirtyPaths,
    snapshotDigest: s.snap.snapshotDigest,
    ...(post ? { postSnapshotDigest: post } : {}),
    noContracts: b.noContracts,
    contracts: b.contracts,
    references: b.references,
    checks: b.checks.map(({ id, verdict, reason, resultDigest, required, cached }) => ({
      id,
      verdict,
      reason,
      resultDigest,
      required,
      cached,
    })),
    acceptances: b.acceptances,
    unresolvedPaths: b.unresolvedPaths,
    unresolvedBlocks: b.unresolvedBlocks,
    ownershipScope: b.ownershipScope,
    ancestry: b.ancestry,
    pinDrift: b.pinDrift,
    trace: b.trace ?? {},
    failures,
    artifact,
  };
}

/** After the export: re-snapshot, hash the artifact, append the record. Returns { record, blocked, lines }. */
export function postExport(state, { artifactPath }) {
  const again = snapshot(state.projectDir, state.deps);
  const failures = [...state.body.failures];
  if (again.snapshotDigest !== state.snap.snapshotDigest)
    failures.push(
      `the game dir changed during the export (snapshot ${state.snap.snapshotDigest.slice(0, 12)} -> ${again.snapshotDigest.slice(0, 12)}): the artifact is not the verified snapshot`,
    );
  const artifact = artifactPath
    ? { path: resolve(artifactPath), sha256: artifactSha(artifactPath) }
    : null;
  const record = appendBuildRecord(
    state.root,
    toRecord(state, failures, artifact, again.snapshotDigest),
    state.deps.lockOpts,
  );
  return { record, blocked: record.label === LABELS.refused, lines: summary(record) };
}

/** pre -> exportFn() -> post; a refused distribution build never reaches exportFn. */
export async function verifiedExport(opts, exportFn) {
  const pre = await preExport(opts);
  if (pre.refused) return { ...pre, blocked: true, exported: false };
  const artifactPath = await exportFn();
  return { ...postExport(pre.state, { artifactPath }), exported: true };
}

/** Human lines for the export log. */
export function summary(r) {
  const head =
    r.label === LABELS.distribution
      ? `${TAG} distribution build VERIFIED`
      : r.label === LABELS.refused
        ? `${TAG} distribution build REFUSED`
        : r.failures.length
          ? `${TAG} DIAGNOSTIC build — not verified`
          : `${TAG} DIAGNOSTIC build (all checks pass; not a distribution build)`;
  const lines = [
    `${head}: ${r.checks.length} check(s), ${r.acceptances.length} acceptance(s), snapshot ${r.snapshotDigest.slice(0, 12)}${r.commit ? ` @ ${r.commit.slice(0, 12)}${r.dirty ? " (dirty)" : ""}` : ""}${r.noContracts ? " — no feature contracts" : ""}`,
  ];
  for (const f of r.failures) lines.push(`${TAG}   [X] ${f}`);
  if (!r.unresolvedBlocks && r.unresolvedPaths.length)
    lines.push(
      `${TAG}   unresolved ownership (labelled): ${r.unresolvedPaths.slice(0, 10).join(", ")}`,
    );
  for (const a of r.ancestry)
    lines.push(
      `${TAG}   ancestry (diagnostic): acceptance seq ${a.seq} commit ${a.commit.slice(0, 12)} ${a.ancestor === true ? "is" : a.ancestor === false ? "is NOT" : "unknown if"} an ancestor of HEAD`,
    );
  for (const p of r.pinDrift)
    lines.push(`${TAG}   pin drift: ${p.feature} pinned r${p.pinned}, now r${p.current}`);
  return lines;
}
