import "./lib/script-run.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ATTEMPT_OUTCOMES, verdictEntry } from "./lib/attempts.mjs";
import { withStamp } from "./lib/row-stamp.mjs";
import { newEventId } from "./lib/telemetry-ids.mjs";
import { HARNESS_ROOT, RUN_LOG } from "./paths.mjs";

// Single source of truth: paths.mjs — resolved against the HARNESS INSTALLATION root, not
// cwd. The bare relative path used to be the default, and appendRun's
// `mkdirSync(recursive)` then created a `.playdreams/var/tracking/` tree wherever the
// process happened to be standing. Its hottest caller is the PostToolUse(Task) hook, whose
// cwd is the triggering tool call's directory. See paths.mjs HARNESS_ROOT.
export const LOG_PATH = join(HARNESS_ROOT, RUN_LOG);
// "unreviewed" = auto-logged by the PostToolUse(Task) hook (coverage net, no
// semantic outcome yet); agents/orchestrator log pass|fail|partial.
// "started" | "unverified" | "launched" | "no-result" | "cancelled" | "timeout" | "error" are the
// attempt rows' runtime states (lib/attempts.mjs, Phase 2.3); "unreviewed" is the legacy auto value.
export const OUTCOMES = ["pass", "fail", "partial", "unreviewed", ...ATTEMPT_OUTCOMES];
// What an agent may pass by hand — "unreviewed" is the hook's, not theirs.
export const AGENT_OUTCOMES = ["pass", "fail", "partial"];
const OUTCOME_SET = new Set(OUTCOMES);

// Optional telemetry fields (Stage A): spread only when defined so pre-telemetry
// rows stay byte-identical and old readers (which ignore unknown keys) are unaffected.
// `blocked` (the dispatch returned BLOCKED) and `escalated` (it was re-run on a
// higher tier via modelFor(t,{escalate:true})) are the B8 routing-feedback
// signals — model-report.mjs --escalations aggregates them per task type.
const OPTIONAL_FIELDS = [
  "lane",
  "stage",
  "featureId",
  "storyId",
  "dispatchId",
  "parentDispatchId",
  "inputTokens",
  "outputTokens",
  "estimatedCostUsd",
  "costUnpriced", // true when the model has no price (run-cost.mjs): unpriced, not a free $0
  "verificationArtifacts",
  "reworkCount",
  "blocked",
  "escalated",
  "featurePins", // [{ feature, revision, blob }] of the contract block a dispatch carried
  "agentId", // the dispatched agent's id (its worktree is agent-<id>) — gallery checkout labels
  // Phase 2.1 (lib/row-stamp.mjs): the release and the role revision that produced the row.
  // appendRun stamps both; a caller-supplied value is kept.
  "harnessVersion",
  "roleRev",
  // Phase 2.3 (lib/attempts.mjs): one attemptId joins start, terminal, claim and verdict rows.
  "phase",
  "attemptId",
  "terminal",
  "claimed",
  "verdictBy",
  "artifact",
  "background",
];

export function makeEntry(e, now = () => new Date().toISOString()) {
  // Every rejection names the flag AND the legal values: agents kept guessing
  // "completed"/"success"/"done" and got a bare `Invalid outcome: done` back.
  if (!OUTCOME_SET.has(e.outcome))
    throw new Error(
      `--outcome: invalid value ${JSON.stringify(e.outcome ?? null)} — expected one of: ${OUTCOMES.join(", ")}` +
        ` (agents log ${AGENT_OUTCOMES.join("|")}; "unreviewed" is set by the dispatch hook)`,
    );
  if (!e.role) throw new Error("--role: required, free text (e.g. dev-worker, art-director)");
  if (!e.model) throw new Error("--model: required, free text (e.g. opus, sonnet, haiku)");
  const opt = {};
  for (const k of OPTIONAL_FIELDS) if (e[k] !== undefined) opt[k] = e[k];
  return {
    ts: now(),
    role: e.role,
    model: e.model,
    taskType: e.taskType,
    task: e.task ?? "",
    outcome: e.outcome,
    durationMs: e.durationMs ?? 0,
    notes: e.notes ?? "",
    ...opt,
  };
}

// TEST ISOLATION (telemetry.mjs appendEvent's rule): a hook a test spawns from this checkout resolves
// LOG_PATH to the LIVE log, whatever root the test meant — 331 fake `dispatch:*` rows leaked that way.
// Under `node --test` (NODE_TEST_CONTEXT, or PLAYDREAMS_TEST_CHILD from spawnEnvForTests) an append
// into this install's own log is skipped; a test naming its own path still writes. An off switch.
export const writesLiveLogUnderTest = (path, env = process.env) =>
  !!(env.NODE_TEST_CONTEXT || env.PLAYDREAMS_TEST_CHILD) && resolve(path) === resolve(LOG_PATH);

export function appendRun(e, path = LOG_PATH, now = () => new Date().toISOString()) {
  const entry = { ...makeEntry(withStamp(e, e.role), now), eventId: e.eventId || newEventId() };
  if (writesLiveLogUnderTest(path)) return entry;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + "\n");
  return entry;
}

export function readRuns(path = LOG_PATH) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function tally(rows, key) {
  const out = {};
  for (const r of rows) {
    const k = r[key];
    out[k] ??= { total: 0, pass: 0, fail: 0, partial: 0, passRate: 0 };
    out[k].total++;
    out[k][r.outcome] = (out[k][r.outcome] ?? 0) + 1;
    out[k].passRate = out[k].pass / out[k].total; // partial counts as non-pass
  }
  return out;
}

export function summarize(rows) {
  return { byModel: tally(rows, "model"), byTaskType: tally(rows, "taskType") };
}

// CLI: node .playdreams/scripts/run-log.mjs --summary
//      node .playdreams/scripts/run-log.mjs add --role dev-worker --model sonnet \
//        --taskType implement --outcome pass [--task "..."] [--notes "..."]
export const USAGE = [
  "usage: run-log.mjs --summary",
  "       run-log.mjs verdict --attempt <tool_use_id> --outcome pass|fail|partial" +
    " --by orchestrator|review|gate|test|owner --artifact <what was checked> [--model M] [--notes ...]",
  "       run-log.mjs add --role R --model M --outcome " +
    `${AGENT_OUTCOMES.join("|")} [--taskType T] [--task ...] [--notes ...] [--blocked] [--escalated]`,
  `  --outcome  one of: ${OUTCOMES.join(", ")} — "unreviewed" is set by the dispatch hook, not by agents`,
  "  --role     free text (dev-worker, art-director, game-designer, growth-lead, ...)",
].join("\n");

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
  } else if (argv.includes("--summary")) {
    console.log(JSON.stringify(summarize(readRuns()), null, 2));
  } else if (argv[0] === "verdict") {
    // The independent verdict on one attempt (main session only: attempt-verdict-guard.mjs).
    const flag = (name) => {
      const i = argv.indexOf(`--${name}`);
      return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
    };
    try {
      const stored = appendRun(
        verdictEntry({
          attemptId: flag("attempt"),
          outcome: flag("outcome"),
          by: flag("by"),
          artifact: flag("artifact"),
          model: flag("model"),
          notes: flag("notes"),
        }),
      );
      console.log(
        `[run-log] verdict ${stored.outcome} by ${stored.verdictBy} on ${stored.attemptId}`,
      );
    } catch (err) {
      console.error(`[run-log] ${err.message}`);
      console.error(USAGE);
      process.exitCode = 1;
    }
  } else if (argv[0] === "add") {
    const flag = (name) => {
      const i = argv.indexOf(`--${name}`);
      return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
    };
    const num = (name) => {
      const v = flag(name);
      return v === undefined ? undefined : Number(v);
    };
    // boolean flags: present = true, absent = undefined (field omitted from the row)
    const bool = (name) => (argv.includes(`--${name}`) ? true : undefined);
    // A bad flag is an operator error, not a crash: print the reason + the usage
    // (which names the legal --outcome set) and exit 1 — never a Node stack trace.
    try {
      const stored = appendRun({
        role: flag("role"),
        model: flag("model"),
        taskType: flag("taskType") ?? "",
        task: flag("task") ?? "",
        outcome: flag("outcome"),
        notes: flag("notes") ?? "",
        lane: flag("lane"),
        stage: flag("stage"),
        featureId: flag("featureId"),
        storyId: flag("storyId"),
        dispatchId: flag("dispatchId"),
        parentDispatchId: flag("parentDispatchId"),
        inputTokens: num("inputTokens"),
        outputTokens: num("outputTokens"),
        reworkCount: num("reworkCount"),
        blocked: bool("blocked"),
        escalated: bool("escalated"),
      });
      console.log(
        `[run-log] ${stored.role}/${stored.model} ${stored.taskType || "(no taskType)"}: ${stored.outcome}`,
      );
    } catch (err) {
      console.error(`[run-log] ${err.message}`);
      console.error(USAGE);
      process.exitCode = 1;
    }
  } else {
    console.error(USAGE);
    process.exitCode = 1;
  }
}
