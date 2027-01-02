#!/usr/bin/env node
// feature-checks — run a feature contract's executable checks (gut | scenario | timing) and record
// the result for the turn-end gate; prove a regression check fails on its known bad revision.
//
//   node .playdreams/scripts/feature-checks.mjs run --feature <ID> [--check <cid>] [--no-record] [--json] [--root <dir>]
//   node .playdreams/scripts/feature-checks.mjs prove-fails --feature <ID> --check <cid> --bad <rev> [--root <dir>]
//
// `run` runs every REQUIRED check (or the one named) — lib/feature-checks-core.mjs — and, unless
// --no-record, writes the `featureChecks` section of feature-verify.json through
// feature-verify-record.mjs: { ok, feature, contractRevision, referenceId, snapshotDigest, results[] },
// stamped with the active feature id, ranAt and source provenance (the turn-end gate's freshness rule).
// `prove-fails` — lib/feature-prove-fails.mjs: temp worktree at <rev>, current check files overlaid,
// the check must FAIL there; then regression.provenFailing is written into the contract.
// Godot only: on Unity/web every check answers `unsupported` (unverifiable).
// EXIT (verdict.mjs): 0 pass · 1 fail / refused / usage · 2 unverifiable · 3 no contract.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { resolveGameRoot, resolveProjectEngine } from "./game-dir.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { runChecks } from "./lib/feature-checks-core.mjs";
import { assertFeatureId } from "./lib/feature-contract-core.mjs";
import { readContract } from "./lib/feature-contract-store.mjs";
import { eventsRoot, readEvents } from "./lib/feature-events-store.mjs";
import { proveFails } from "./lib/feature-prove-fails.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { runCapture } from "./run-capture.mjs";
import { runSmoke } from "./run-smoke.mjs";
import { EXIT, line, merge, verdict } from "./verdict.mjs";

const USAGE =
  "usage: feature-checks.mjs run --feature <ID> [--check <cid>] [--no-record] [--json] [--root <dir>]\n" +
  "       feature-checks.mjs prove-fails --feature <ID> --check <cid> --bad <rev> [--root <dir>]";
const VALUES = ["feature", "check", "bad", "root"];
const BOOLS = ["no-record", "json"];

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].startsWith("--") ? rest[i].slice(2) : null;
    if (k && BOOLS.includes(k)) flags[k] = true;
    else if (k && VALUES.includes(k) && i + 1 < rest.length) flags[k] = rest[++i];
    else throw new Error(`unexpected argument ${rest[i]}\n${USAGE}`);
  }
  if (cmd !== "run" && cmd !== "prove-fails") throw new Error(USAGE);
  if (!flags.feature) throw new Error(`${cmd} needs --feature <ID>\n${USAGE}`);
  assertFeatureId(flags.feature);
  if (cmd === "prove-fails" && (!flags.check || !flags.bad))
    throw new Error(`prove-fails needs --check <cid> and --bad <rev>\n${USAGE}`);
  return { cmd, flags };
}

/** The verdict over a result list: any fail -> fail, any unverifiable -> unverifiable. */
export function resultsVerdict(results) {
  if (!results.length) return merge([], { unit: "check(s)" }); // unverifiable: nothing ran
  return merge(
    results.map((r) =>
      r.status === "pass"
        ? verdict({ status: "pass", checked: 1, of: 1, unit: "check(s)" })
        : verdict({
            status: r.status,
            checked: 0,
            of: 1,
            unit: "check(s)",
            reason: `${r.check}: ${r.reason}`,
          }),
    ),
    { unit: "check(s)" },
  );
}

/** The featureChecks record (unstamped). `ok` is true only when every result passed. */
export function buildRecord(contract, run) {
  return {
    ok: run.results.length > 0 && run.results.every((r) => r.status === "pass"),
    feature: contract.feature,
    contractRevision: contract.revision,
    referenceId: contract.reference?.integrated?.id ?? null,
    snapshotDigest: run.snapshotDigest,
    results: run.results,
  };
}

const deps = (root) => {
  loadEnvInto(root);
  return {
    godotBin: process.env.GODOT_BIN || "godot",
    runCaptureFn: runCapture,
    runSmokeFn: runSmoke,
    engine: resolveProjectEngine(root) ?? "godot",
    events: readEvents(eventsRoot(root)),
  };
};

/** Run once. Returns { code, out, err }; never exits. `inject` overrides runners for tests. */
export async function run(argv, { cwd = process.cwd(), inject = {} } = {}) {
  let p;
  try {
    p = parseArgs(argv);
  } catch (e) {
    return { code: EXIT.fail, out: "", err: e.message };
  }
  const { cmd, flags } = p;
  const root = harnessRoot(flags.root ?? cwd);
  const contract = readContract(root, flags.feature);
  if (!contract)
    return { code: EXIT.absent, out: "", err: `feature-checks: no contract for ${flags.feature}` };
  const d = { ...deps(root), ...inject };
  const base = { root, contract, events: d.events, engine: d.engine, godotBin: d.godotBin };
  const runners = {
    runCaptureFn: d.runCaptureFn,
    runSmokeFn: d.runSmokeFn,
    userDirFn: d.userDirFn,
  };
  if (cmd === "prove-fails") {
    try {
      const r = await proveFails({
        root,
        feature: flags.feature,
        checkId: flags.check,
        bad: flags.bad,
        git: d.git,
        tmpRoot: d.tmpRoot,
        runCheckIn: async (projectDir) =>
          (await runChecks({ ...base, ...runners, projectDir, checkId: flags.check })).results[0],
      });
      return {
        code: EXIT.pass,
        out: `proven: ${flags.check} fails on ${r.provenFailing.rev.slice(0, 12)} (${r.result.reason}); provenFailing recorded`,
        err: "",
      };
    } catch (e) {
      return {
        code: e.code === "UNVERIFIABLE" ? EXIT.unverifiable : EXIT.fail,
        out: "",
        err: `feature-checks: ${e.message}`,
      };
    }
  }
  if (flags.check && !contract.checks.some((c) => c.id === flags.check))
    return {
      code: EXIT.fail,
      out: "",
      err: `feature-checks: no check ${flags.check} in ${flags.feature}`,
    };
  const result = await runChecks({
    ...base,
    ...runners,
    projectDir: d.projectDir ?? resolveGameRoot(root),
    checkId: flags.check ?? null,
  });
  const v = resultsVerdict(result.results);
  const record = buildRecord(contract, result);
  let note = "";
  if (!flags["no-record"]) {
    const stamped = stampFreshness(record, { featureId: readFeatureId(root), root });
    const w = writeVerifyRecord("featureChecks", stamped, { root });
    if (!w.ok) note = `\n[feature-checks] WARNING: could not record featureChecks: ${w.error}`;
  }
  const out = flags.json
    ? JSON.stringify({ verdict: v, ...record }, null, 2)
    : [
        line("feature-checks", v),
        ...record.results.map(
          (r) => `  ${r.status.toUpperCase()} ${r.check} (${r.kind}): ${r.reason}`,
        ),
      ].join("\n");
  return { code: EXIT[v.status], out, err: note.trim() };
}

if (isEntrypoint(import.meta.url)) {
  const r = await run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
