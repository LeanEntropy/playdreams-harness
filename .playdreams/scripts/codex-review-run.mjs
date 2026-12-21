// Run layer for the external Codex review wrapper (codex-review.mjs): resolve the model against
// the reviewer floor, take the user-wide lock, capture the immutable snapshot (or hash the live
// inputs), lay down the run directory and launch detached. Harvesting a launched run lives in
// codex-review-harvest.mjs; the CLI in codex-review.mjs is argv parsing and printing over both.
//
// RUN DIRECTORIES LIVE IN THE PROJECT under .playdreams/var/cache/codex-runs (0700 on POSIX;
// codex-review-inputs.mjs says why a shared temp dir is unsafe). Containment is proved by a
// `git status --porcelain` diff taken before and after the run; the cache root carries its own
// `*` .gitignore, so a run dir never appears in that diff as the wrapper's own mutation.
//
// LIFECYCLE (plan §2.9): the lock (lib/codex-lock.mjs) is taken before anything is captured or
// launched, rewritten to `running` with the codex pid + start time after the launch, and released
// by compare-and-delete on every path that returns without a live process. Releasing a LAUNCHED
// run's lock is the harvest's job, and only once that process has exited.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkInputs,
  ensurePrivateDir,
  git,
  outputModeFor,
  pickWitness,
  rerunArgs,
  runsBase,
  scopeWarnings,
  snapshotWitness,
} from "./codex-review-inputs.mjs";
import { buildArgv, launch, readDoctor, resolveBin, sandboxPlan } from "./codex-review-launch.mjs";
import { buildPrompt } from "./codex-review-prompt.mjs";
import { readCatalog, readDigest, resolvedCliVersion } from "./lib/codex-catalog.mjs";
import { authMode } from "./lib/codex-doctor.mjs";
import { acquireLock, lockPath, markRunning, releaseLock } from "./lib/codex-lock.mjs";
import {
  currentSelection,
  ensureSelection,
  loadModelsPolicy,
  resolveReviewer,
} from "./lib/codex-models.mjs";
import { defaultProc, waitExit } from "./lib/codex-proc.mjs";
import { schemaPath } from "./lib/codex-review-output.mjs";
import { captureSnapshot, hashLive, REVIEW_DIR } from "./lib/codex-snapshot.mjs";
import { repoRoot as findRepoRoot } from "./paths.mjs";

export { runsBase } from "./codex-review-inputs.mjs";
export const DEFAULT_DEADLINE_MS = 20 * 60_000;

/**
 * Resolve the Codex model through the project's ACCEPTED selection (lib/codex-models.mjs), never
 * the policy's recommendation directly. The floor uses the model's attested tier; no --authoredBy
 * means the router's DEFAULT_REVIEW_TIER. Returns ok:false + the fix (no spend) when it must stop.
 * `policy`/`selection`/`catalog`/`cliVersion` are injectable for tests; otherwise read from `root`.
 */
export function resolveModel(o = {}) {
  const root = o.root ?? findRepoRoot(import.meta.url);
  const policy = o.policy ?? loadModelsPolicy(root);
  const selection =
    o.selection ??
    (o.dryRun ? currentSelection(root, policy) : ensureSelection(root, policy).selection);
  const catalog =
    o.catalog ??
    readCatalog({ priorIdentityHash: readDigest(root)?.baseline?.identityHash ?? null });
  return resolveReviewer({
    role: o.role,
    model: o.model,
    authoredBy: o.authoredBy,
    reasoning: o.reasoning,
    acceptUnlisted: o["accept-unlisted"] ?? o.acceptUnlisted,
    policy,
    selection,
    catalog,
    cliVersion: o.cliVersion ?? null,
  });
}

function writeRun(dir, files) {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content, "utf8");
}

/**
 * Build the prompt, lay down the run directory and (unless --dry-run) launch detached under the
 * user-wide lock. `deps` are seams for the tests (root, bin, cliVersion, resolveModel, doctor,
 * launch, proc, now, lockPath); production passes none.
 */
export function startRun(o, deps = {}) {
  const root = deps.root ?? findRepoRoot(import.meta.url);
  const stop = checkInputs(o, root);
  if (stop) return stop;
  const bin = deps.bin ?? resolveBin();
  // Read for a dry run too (cached by installation identity), so its argv carries the same
  // version-gated execution pins a real run would.
  const cliVersion = "cliVersion" in deps ? deps.cliVersion : resolvedCliVersion(bin, { root });
  const dry = Boolean(o["dry-run"]);
  const reasoning = o.reasoning ?? "high";
  const r = (deps.resolveModel ?? resolveModel)({ ...o, root, cliVersion, dryRun: dry, reasoning });
  if (!r.ok) return { status: r.status, reason: r.reason };
  // ONE `codex doctor` read per real run (a diagnostic, no tokens), shared by the sandbox check and
  // the auth-mode report. A dry run spawns nothing: it reports what a real run would check.
  let doctorText;
  const doctor = () => {
    if (doctorText === undefined) doctorText = (deps.doctor ?? readDoctor)(bin);
    return doctorText;
  };
  const plan = sandboxPlan(process.platform, {
    allowBypass: o["allow-bypass"],
    doctor: dry ? null : doctor,
  });
  if (plan.refuse && !dry) return { status: "absent", reason: plan.refuse };
  const warnings = [...(r.warnings ?? []), ...scopeWarnings(o)];
  if (plan.refuse)
    warnings.push(
      process.platform === "win32"
        ? `a real run would refuse here: ${plan.refuse}`
        : "a real run reads `codex doctor` first and refuses unless it names a known sandbox backend (or --allow-bypass is passed)",
    );
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runId = `${o.mode}-${stamp}-${randomBytes(3).toString("hex")}`;
  const dir = o["out-dir"] ? resolve(o["out-dir"]) : join(ensurePrivateDir(runsBase(root)), runId);
  const proc = deps.proc ?? defaultProc;
  const now = deps.now ?? Date.now;
  const lockFile = deps.lockPath ?? lockPath();
  let lock = null;
  if (!dry) {
    lock = acquireLock({ path: lockFile, now, proc });
    if (!lock.ok) return { status: "busy", reason: lock.reason, holder: lock.holder };
  }
  const outputMode = outputModeFor(o); // fixed BEFORE launch, recorded in meta.json
  const ctx = { o, deps, root, bin, cliVersion, dry, reasoning, r, plan, warnings, runId, dir };
  ctx.outputMode = outputMode;
  Object.assign(ctx, { proc, now, lock, lockFile, pid: null });
  try {
    ctx.auth = dry ? null : authMode(doctor());
    const out = prepareAndLaunch(ctx);
    if (lock && out.status !== "launched") releaseLock(lockFile, lock.nonce);
    return out;
  } catch (err) {
    // A failed launch never leaves the lock behind. If the process did start before the failure,
    // it is unharvestable without its meta.json: kill its tree first, so the release is honest.
    if (ctx.pid) proc.kill(ctx.pid);
    if (ctx.pid && !waitExit(ctx.pid, null, 5_000, proc))
      return {
        status: "fail",
        reason: `launched pid ${ctx.pid} but then failed (${err.message}); it did not exit when killed, so the lock is kept`,
      };
    if (lock) releaseLock(lockFile, lock.nonce);
    return { status: "fail", reason: `the run could not be prepared or launched: ${err.message}` };
  }
}

function prepareAndLaunch(c) {
  const { o, root, dir, r, plan, lock } = c;
  const live = Boolean(o.live);
  const sel = {
    base: o.base,
    uncommitted: o.uncommitted,
    targets: o.targets ?? [],
    contexts: o.contexts ?? [],
  };
  ensurePrivateDir(dir);
  const snap = live ? null : captureSnapshot({ root, snapDir: join(dir, "snapshot"), ...sel });
  const liveBefore = live ? hashLive({ root, ...sel }) : null;
  const witness = live ? pickWitness({ ...o, root }) : snapshotWitness(snap, o.witness, root);
  if (!witness)
    return {
      status: "absent",
      reason: live
        ? "no readable witness file — pass --witness <path> (it is what proves the reviewer read this tree)"
        : "no witness file in the snapshot — the review captured no file (or --witness names a file outside it)",
    };
  const workRoot = live ? root : snap.snapDir;
  const probePath = live ? join(dir, "probe.txt") : join(snap.snapDir, REVIEW_DIR, "probe.txt");
  const byRole = (role) =>
    snap ? snap.files.filter((f) => f.role === role).map((f) => f.abs) : [];
  const prompt = buildPrompt({
    mode: o.mode,
    repoRoot: root,
    probePath,
    witness,
    targets: live ? sel.targets.map((t) => resolve(root, t)) : byRole("target"),
    contexts: live ? sel.contexts.map((t) => resolve(root, t)) : byRole("context"),
    base: o.base,
    uncommitted: o.uncommitted,
    focus: o.focus,
    authoredBy: o.authoredBy ?? null,
    outputMode: c.outputMode,
    snapshot: snap && {
      changed: byRole("changed").length,
      root: snap.snapDir,
      manifestPath: snap.manifestPath,
      manifestHash: snap.manifestHash,
      patchPath: snap.patchPath,
      refs: snap.manifest.refs,
    },
  });
  const argv = buildArgv({
    model: r.model,
    plan,
    repoRoot: workRoot,
    lastPath: join(dir, "last.md"),
    reasoning: c.reasoning,
    cliVersion: c.cliVersion,
    snapshot: !live,
    outputSchema: c.outputMode === "schema" ? schemaPath() : null,
  });
  const review = live
    ? { review: "live", refs: liveBefore.refs, inputs: Object.keys(liveBefore.files).length }
    : {
        review: "snapshot",
        snapshotDir: snap.snapDir,
        manifestHash: snap.manifestHash,
        refs: snap.manifest.refs,
        inputs: snap.files.length,
      };
  const common = {
    dir,
    runId: c.runId,
    model: r.model,
    tier: r.tier,
    role: r.role,
    attestation: r.attestation.label,
    cliVersion: c.cliVersion,
    sandbox: plan,
    argv: [c.bin, ...argv],
    outputMode: c.outputMode,
    rerunArgs: rerunArgs(o),
    ...review,
  };
  if (c.dry) {
    writeRun(dir, { "prompt.txt": prompt });
    return {
      status: "dry-run",
      ...common,
      warnings: c.warnings,
      witness,
      promptChars: prompt.length,
    };
  }
  const token = randomBytes(12).toString("hex");
  const before = git(["status", "--porcelain"], root);
  writeRun(dir, { "prompt.txt": prompt, "events.jsonl": "", "err.txt": "" });
  writeFileSync(probePath, `PROBE-TOKEN: ${token}\n`, "utf8");
  if (liveBefore) writeRun(dir, { "live-inputs.json": `${JSON.stringify(liveBefore, null, 2)}\n` });
  const pid = (c.deps.launch ?? launch)({
    bin: c.bin,
    argv,
    cwd: workRoot,
    promptPath: join(dir, "prompt.txt"),
    outPath: join(dir, "events.jsonl"),
    errPath: join(dir, "err.txt"),
  });
  c.pid = pid;
  const processStartTime = c.proc.startTime(pid);
  const startedMs = c.now();
  const deadlineMs = Number(o["deadline-ms"] ?? DEFAULT_DEADLINE_MS);
  const deadlineAt = startedMs + deadlineMs;
  const warnings = [...c.warnings];
  if (!markRunning(c.lockFile, lock.nonce, { pid, processStartTime, deadlineAt }))
    warnings.push(
      "the review lock was taken over during init (it was judged stale); this run is not serialised",
    );
  if (!processStartTime)
    warnings.push(
      `could not read the start time of pid ${pid}: PID reuse cannot be detected and the deadline will not kill it (use --cancel)`,
    );
  const meta = {
    ...common,
    pid,
    processStartTime,
    mode: o.mode,
    auth: c.auth,
    resolveWarnings: warnings,
    authoredBy: r.author,
    repoRoot: root,
    startedAt: new Date(startedMs).toISOString(),
    deadlineMs,
    deadlineAt,
    lockPath: c.lockFile,
    lockNonce: lock.nonce,
    before,
    expected: {
      token,
      model: r.model,
      sandbox: plan.expectSandbox,
      forbidSandbox: plan.forbidSandbox,
      witnessPath: witness.path,
      witnessBytes: witness.bytes,
      manifestHash: snap ? snap.manifestHash : null,
    },
    witnessDirty: witness.dirty,
  };
  writeRun(dir, { "meta.json": `${JSON.stringify(meta, null, 2)}\n` });
  return { status: "launched", ...meta };
}
