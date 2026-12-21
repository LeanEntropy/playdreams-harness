#!/usr/bin/env node
// USER-TRIGGERED ONLY. An external Codex review is opt-in and user-approved (doctrine
// Non-negotiable #3): the user decides when Codex is spent. This script has NO automatic
// invocation path and must never acquire one — do not call it from a hook, a gate, an auto-route
// or offer, a turn-end check, a pre-push gate, a CI path, or any other script. It is a MECHANISM
// the user (or the orchestrator, once the user has said yes) invokes explicitly, and nothing else.
// The rule is enforced, not remembered: codex-exec-boundary.test.mjs proves no automatic entrypoint
// (hook, settings command, git hook, CI workflow, skill, context, scheduler job) can reach startRun
// or launch. Direct Codex CLI use is allowed for any purpose.
//
// This wrapper is the recommended path for plan and code reviews because it adds the reviewer
// floor, the cost ceiling and the run proof.
//
//   node .playdreams/scripts/codex-review.mjs plan --target <path.md> --authoredBy opus --wait
//   node .playdreams/scripts/codex-review.mjs code --base main --authoredBy opus --wait
//   node .playdreams/scripts/codex-review.mjs --poll --run <runId>        # harvest a launched run
//   node .playdreams/scripts/codex-review.mjs --cancel --run <runId>      # kill its tree, harvest
//   node .playdreams/scripts/codex-review.mjs plan --target <f> --dry-run # prompt + argv, no spawn
//   node .playdreams/scripts/codex-review.mjs models show|accept|compare|doctor|--refresh
//   node .playdreams/scripts/codex-review.mjs models ceiling <low|standard|high>   # OWNER-RUN only
//
// PERMISSIONS: no run is unsandboxed unless --allow-bypass is passed, on every platform. Windows has
// no confirmed sandbox yet, so a Windows run without the flag refuses before spending; with it, the
// wrapper prints what the flag allows. Every run reports the auth mode read from `codex doctor`.
//
// WHICH MODEL RUNS: the project's ACCEPTED model for the role (.playdreams/var/state/codex-models.json),
// or an explicit --model. The harness's recommendation only ever produces a banner offer; `models
// accept <role> <model>` is the one way to change the selection, and only after the user picks.
// The reviewer floor uses the model's attested tier; no --authoredBy means opus.
//
// WHAT IS REVIEWED: an immutable snapshot by default — the patch and files captured at launch into
// the run directory, with a sha256 manifest; a ref moved later changes nothing. --context <path>
// adds files the reviewer needs; --live reviews the live tree instead and marks any input edited
// mid-run STALE. A tree change during a snapshot review WARNS (`treeChanged` lists every file:
// check whether Codex wrote any); in --live it invalidates the run. One run at a time per machine
// (lock ~/.playdreams/codex-review.lock, held until the codex process exits); --deadline-ms
// (default 20 min) kills the process tree on a later harvest; --timeout-ms is only how long --wait
// waits. A plan review snapshots only the plan: without --context (or --live) the wrapper warns
// that code claims cannot be checked.
//
// OUTPUT MODE is fixed before launch and recorded in meta.json: `schema` (the default: one JSON
// object, --output-schema, validated in-house, printed as compact findings) or `legacy` (proof +
// VERDICT lines; --output-mode legacy). A schema run whose output is not schema JSON is invalid and
// prints the exact legacy rerun command; it is never rerun automatically (a rerun is paid).
// RUN VALIDITY (valid|invalid|incomplete + reasons) is reported apart from the review verdict.
//
// Flags: --target <path> (repeatable) - --context <path> (repeatable) - --live - --base <ref> -
//   --uncommitted - --focus <text> - --deadline-ms N - --output-mode <schema|legacy> -
//   --role <reviewer-strong|reviewer-standard|reviewer-frontier> - --model <id> - --accept-unlisted -
//   --authoredBy <tier> - --witness <path> - --reasoning <low|medium|high> - --out-dir <abs> -
//   --wait [--timeout-ms N] - --allow-bypass - --json - --dry-run - --poll|--cancel --run <id>
//
// Exit codes are verdict.mjs's: 0 the review completed AND every check passed - 1 a check failed
// (an empty review, no proof of a local read, a mutated tree in --live, a substituted model, a
// model the resolution refused, a changed snapshot, a deadline kill) - 2 still running, another
// review holds the lock, or undecidable (incl. a catalog that needs a refresh) - 3 a declared input
// is missing. The REVIEW's own verdict (pass/conditional-pass/fail) is reported separately and is
// never the exit code. The headline names both, verdict first (`[X] codex-review: verdict FAIL (6
// finding(s)) — valid run, ...` exits 0; `[V]` only for verdict pass); --json adds `headline` and
// `runValid` (= exit 0; `v.status` is run validity, `reviewVerdict` the review's).
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cancelRun, harvest } from "./codex-review-harvest.mjs";
import { runDirFor } from "./codex-review-inputs.mjs";
import { sleep } from "./codex-review-launch.mjs";
import { startRun } from "./codex-review-run.mjs";
import { authText } from "./lib/codex-doctor.mjs";
import { headline, resultLines } from "./lib/codex-review-output.mjs";
import { appendRun } from "./run-log.mjs";
import { EXIT, MARK } from "./verdict.mjs";

const TOOL = "codex-review";
// Deliberately under the Bash tool's 10-minute ceiling: at the ceiling the wrapper shell is killed
// and the orphaned codex.exe loses its console, after which its children die instantly and the
// review comes back silently empty. Returning first, with a runId to poll, is how that is avoided.
const DEFAULT_WAIT_MS = 480_000;
const POLL_MS = 5_000;

const VALUE_FLAGS = new Set([
  "target",
  "base",
  "focus",
  "role",
  "model",
  "authoredBy",
  "witness",
  "reasoning",
  "out-dir",
  "timeout-ms",
  "deadline-ms",
  "output-mode",
  "context",
  "run",
]);
const BOOL_FLAGS = new Set([
  "uncommitted",
  "wait",
  "json",
  "dry-run",
  "allow-bypass",
  "accept-unlisted",
  "poll",
  "cancel",
  "live",
  "help",
]);

export function parseArgs(argv) {
  const o = { targets: [], contexts: [], mode: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (BOOL_FLAGS.has(name)) {
        o[name] = true;
      } else if (VALUE_FLAGS.has(name)) {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith("--")) throw new TypeError(`missing value for ${a}`);
        if (name === "target") o.targets.push(v);
        else if (name === "context") o.contexts.push(v);
        else o[name] = v;
        i++;
      } else {
        throw new TypeError(`unknown flag: ${a}`);
      }
    } else if (o.mode === undefined) {
      o.mode = a;
    } else {
      throw new TypeError(`unexpected argument: ${JSON.stringify(a)}`);
    }
  }
  return o;
}

/**
 * Map a finished run onto a run-log row. The wrapper's own verdict dominates: a review that could
 * not be shown to have read the tree is logged `fail` whatever prose it produced.
 */
export function outcomeFor({ wrapper, reviewVerdict }) {
  if (wrapper !== "pass") return "fail";
  if (reviewVerdict === "pass") return "pass";
  if (reviewVerdict === "fail") return "fail";
  return "partial";
}

function logTelemetry(r) {
  const usage = r.events?.usage ?? {};
  try {
    appendRun({
      role: "external-reviewer",
      model: r.meta.model,
      taskType: "review",
      task: `${r.meta.mode} review (${r.meta.runId})`,
      outcome: outcomeFor({ wrapper: r.v.status, reviewVerdict: r.reviewVerdict }),
      notes: `wrapper=${r.v.status} run=${r.validity?.status} output=${r.meta.outputMode ?? "legacy"} reviewVerdict=${r.reviewVerdict ?? "none"} tier=${r.meta.tier}`,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
    });
  } catch (err) {
    console.error(`[${TOOL}] run-log-failed: ${err.message}`);
  }
}

function printResult(r, asJson) {
  if (asJson) {
    const done = r.status === "finished";
    const head = done ? { headline: headline(r, MARK, TOOL), runValid: r.v.status === "pass" } : {};
    console.log(JSON.stringify({ ...head, ...r, report: undefined }, null, 2));
    return;
  }
  if (r.status === "running") {
    console.log(
      `${MARK.unverifiable} ${TOOL}: still running (pid ${r.meta.pid}) — poll: node .playdreams/scripts/codex-review.mjs --poll --run ${r.meta.runId}`,
    );
    for (const w of r.warnings) console.log(`  ${MARK.unverifiable} ${w}`);
    return;
  }
  const u = r.events?.usage;
  console.log(headline(r, MARK, TOOL));
  console.log(`  report:  ${join(r.dir, "last.md")}`);
  console.log(`  auth:    ${authText(r.meta.auth)}`);
  console.log(
    `  banner:  version=${r.banner.version ?? "?"} model=${r.banner.model ?? "?"} sandbox=${r.banner.sandbox ?? "?"} effort=${r.banner.reasoningEffort ?? "?"}`,
  );
  console.log(
    `  proof:   local-read=${r.proof.ok ? "confirmed" : "NOT CONFIRMED"} witness=${r.meta.expected.witnessBytes}B${r.meta.witnessDirty ? " (locally modified — unobtainable from any remote)" : ""}`,
  );
  console.log(`  tree:    ${r.tree.changed ? "CHANGED during the review" : "unchanged"}`);
  console.log(
    r.meta.review === "snapshot"
      ? `  review:  snapshot ${r.meta.snapshotDir} (${r.meta.inputs} file(s), manifest sha256 ${r.meta.manifestHash})`
      : `  review:  LIVE tree (${r.meta.inputs ?? "?"} input(s) hashed; ${r.stale?.length ? `${r.stale.length} STALE` : "none stale"})`,
  );
  if (r.outcome) console.log(`  ended:   ${r.outcome} (process tree killed); lock ${r.lock}`);
  if (u)
    console.log(
      `  tokens:  in=${u.input_tokens} cached=${u.cached_input_tokens} out=${u.output_tokens}`,
    );
  for (const line of resultLines(r, MARK.fail)) console.log(line);
  for (const w of r.warnings) console.log(`  ${MARK.unverifiable} ${w}`);
  for (const e of r.errors) console.log(`  ${MARK.fail} ${e}`);
}

function fail(msg, code = EXIT.fail) {
  console.error(`[${TOOL}] ${msg}`);
  return code;
}

function finish(r, asJson) {
  printResult(r, asJson);
  if (r.status === "running") return EXIT.unverifiable;
  logTelemetry(r);
  return r.v.status === "pass" ? EXIT.pass : EXIT.fail;
}

function usage() {
  // The header block IS the help text — taken by shape (every leading `//` line after the shebang)
  // rather than by a line range, so editing the header can never silently truncate `--help`.
  const out = [];
  for (const line of readFileSync(new URL(import.meta.url), "utf8")
    .split("\n")
    .slice(1)) {
    if (!line.startsWith("//")) break;
    out.push(line.replace(/^\/\/ ?/, ""));
  }
  return out.join("\n");
}

export async function main(argv) {
  if (argv[0] === "models")
    return (await import("./codex-review-models.mjs")).modelsMain(argv.slice(1));
  const o = parseArgs(argv);
  if (o.help || (!o.mode && !o.poll && !o.cancel)) {
    console.log(usage());
    return EXIT.pass;
  }
  if (o.poll || o.cancel) {
    let dir = o["out-dir"] ? resolve(o["out-dir"]) : null;
    try {
      if (!dir && o.run) dir = runDirFor(o.run);
    } catch (err) {
      return fail(err.message);
    }
    if (!dir) return fail("--poll/--cancel need --run <runId> or --out-dir <abs>");
    const r = o.cancel ? cancelRun(dir) : harvest(dir);
    if (r.status === "absent") return fail(r.reason, EXIT.absent);
    return finish(r, o.json);
  }
  const started = startRun(o);
  if (started.status === "absent") return fail(started.reason, EXIT.absent);
  if (started.status === "fail") return fail(started.reason, EXIT.fail);
  if (started.status === "busy") return fail(started.reason, EXIT.unverifiable);
  if (started.status === "needs-refresh") return fail(started.reason, EXIT.unverifiable);
  for (const w of started.warnings ?? started.resolveWarnings ?? [])
    console.error(`[${TOOL}] ${MARK.unverifiable} ${w}`);
  if (started.status === "dry-run") {
    console.log(
      o.json
        ? JSON.stringify(started, null, 2)
        : `${MARK.pass} ${TOOL}: dry run${started.sandbox.permission ? `\n  --allow-bypass: ${started.sandbox.permission}` : ""}\n  argv: ${started.argv.join(" ")}\n  prompt: ${join(started.dir, "prompt.txt")} (${started.promptChars} chars)\n  witness: ${started.witness.path} (${started.witness.bytes}B)`,
    );
    return EXIT.pass;
  }
  console.error(
    `[${TOOL}] launched ${started.runId} (pid ${started.pid}, ${started.model}, ${started.sandbox.reason})`,
  );
  if (started.sandbox.permission)
    console.error(`[${TOOL}] --allow-bypass: ${started.sandbox.permission}`);
  console.error(`[${TOOL}] auth: ${authText(started.auth)}`);
  if (!o.wait) {
    console.log(
      o.json
        ? JSON.stringify(started, null, 2)
        : `${MARK.unverifiable} ${TOOL}: running — harvest with: node .playdreams/scripts/codex-review.mjs --poll --run ${started.runId}`,
    );
    return EXIT.unverifiable;
  }
  const deadline = Date.now() + Number(o["timeout-ms"] ?? DEFAULT_WAIT_MS);
  let r = harvest(started.dir);
  while (r.status === "running" && Date.now() < deadline) {
    await sleep(POLL_MS);
    r = harvest(started.dir);
  }
  return finish(r, o.json);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`[${TOOL}] ${err.message}`);
      process.exitCode = EXIT.fail;
    },
  );
}
