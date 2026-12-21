// Unified harness telemetry — ONE typed, append-only event log for every usage
// signal that isn't already covered by harness-insights.jsonl / model-runs.jsonl /
// cost-ledger.jsonl. Deliberately a SINGLE file (tracking/telemetry.jsonl): each
// line is `{ts, kind, ctx, ...}`; reports filter by `kind`. No per-tracker files.
//
// Cost model: capture is FREE — written by deterministic hooks/scripts, never by
// model narration. `kind:"mcp"` (+ harness-insights) is the MANDATORY floor and is
// always written; every other kind is gated by the one switch HARNESS_TELEMETRY
// (default on). See agent-extensions/_telemetry.md. Pure fns are unit-tested.
//
// NB: reads scope-state.json DIRECTLY (not via scope-state.mjs) so scope-state.mjs
// can import THIS module to emit gate/stage events without an import cycle.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { EnvConfigError, loadEnvInto } from "./lib/env-layers.mjs";
import { agentOutcomeRefusal } from "./lib/outcome-reason.mjs";
import { attributionFromFlags } from "./lib/persona-rev.mjs";
import { reasonCodeTable } from "./lib/roles-derive.mjs";
import { harnessVersionOf } from "./lib/row-stamp.mjs";
import { shareFlags } from "./lib/share-switches.mjs";
import { EVENT_ENUMS, normalizeEnums } from "./lib/telemetry-enums.mjs";
import { newEventId } from "./lib/telemetry-ids.mjs";
import { telemetrySwitch } from "./lib/telemetry-switch.mjs";
import { mcpClass } from "./mcp-classes.mjs";
import {
  GAME_PILLARS,
  HARNESS_ROOT,
  resolveRead,
  SCOPE_STATE,
  TELEMETRY_CURSOR,
  TELEMETRY_LOG,
  TRACKING_DIR,
} from "./paths.mjs";

export { TELEMETRY_CURSOR, TELEMETRY_LOG };

export const KINDS = [
  "mcp", // an MCP tool was called (server, tool, ok) — or a usefulness verdict (match)
  "gate", // a production gate (A/B/C) was stamped — owner-attributable latency
  "stage", // a pipeline stage transition (from -> to)
  "hookgate", // a PreToolUse/Stop gate hook fired/blocked/passed
  "art-iter", // an image-gen attempt / art-investigate strike (assetKey, attempt, failReason)
  "play-iter", // a gameplay review->fix cycle (featureId, attempt, reason)
  "companion", // a companion round was presented / responded-to (channel, usedOption)
  "agent", // a Civi/Jen deliverable decision (outcome, reasonCode) — agent-perf
  "economy", // an economy-review run (verdict, segments, horizon) — solvency-loop usage
  "growth", // a growth-review run (verdict, cohorts, roas, evaluationDay) — UA-economics usage
  "adoption", // a MEASURED value for a named adoption metric (metric, value, phase, item)
  // A knowledge file was READ successfully or CHANGED (log-knowledge.mjs). Lives in THIS log
  // rather than a sibling file so it inherits the ctx stamping, the collection toggle and the
  // central sync for free — a `knowledge-reads.jsonl` would need all three re-implemented.
  "knowledge", // (event: read|change, path, kind, ok, reuseAfterChange?, changedAt?)
  // A lesson candidate was proposed / approved / rejected / rolled back (lesson-propose.mjs).
  // Proposed-vs-approved per role and session is the anti-rubber-stamp measure (lesson-report.mjs).
  "lesson", // (action, role, id, by?, session, scope)
  // A persona memory-replay block was produced for a dispatch (memory-replay-telemetry.mjs).
  "memory-replay", // (agent, ceiling, considered, emitted, dropped, injectedChars, pinnedChars, truncated)
  // The SessionStart memory status lines that were active (memory-status.mjs) — the Tier-3 ablation.
  "memory-status", // (active: overflow|projection|auto-memory[], autoMemoryState, autoMemoryPct)
  // An engine version newer than the harness tested was seen in a project (once per version).
  "engine-version", // (engine, version, versionClass)
  // One harness tool or pipeline run (lib/pipeline-event.mjs, log-dispatch Skill). No args/paths/text.
  "tool-run", // (via: skill|command|script|pipeline, name, outcome: ok|fail|other|verdict-no|tool-failed, durationMs?, failReason?)
  // A domain-routing miss (lib/domain-route.mjs). Enums only — never a prompt, command or path.
  "domain-route", // (point: dispatch|write|answer, domain, owner, actor)
  // An offered external-tool update ran (tool-currency.mjs apply/recover). No paths.
  "tool-update", // (tool, from, to, outcome: kept|pending-restart|pending-verify|failed|rolled-back|rollback-failed, failedCheck, os)
  // A named capability failed in the field: the MCP probe, a CLI-surface check or the mcp-wrap gate.
  "tool-capability-failure", // (tool, version, capability, os)
];

// Adoption metrics — the fixed vocabulary of "did this change help?" measurements.
// A metric is only in this table if its DEFINITION is settled; `needs` names the one
// missing emitter, so the report can say "not collected because X" instead of guessing.
// NEVER estimate one of these: an item with no recorded baseline is not eligible to be
// called successful (that is the whole point of the table).
export const ADOPTION_METRICS = {
  "capture-flake-rate": {
    judges: "1.2/1.5/2.1",
    unit: "share",
    needs: "run-web-capture.mjs must record a per-shot PNG hash per run",
  },
  "baseline-false-positive-rate": {
    judges: "2.3",
    unit: "share",
    needs: "a baseline-diff run must record flagged-vs-accepted verdicts",
  },
  "hitch-detection-yield": {
    judges: "2.4",
    unit: "share",
    needs: "run-web-profile must exist and record flagged hitches + their fix outcome",
  },
  "bake-usage": {
    judges: "2.2",
    unit: "count",
    needs: 'an asset pipeline that records assetMapping.<cat>.method = "procedural-bake"',
  },
  "time-to-first-playable": {
    judges: "2.2/3.2",
    unit: "ms",
    needs:
      "the report to read the typed first-playable line milestones.mjs now writes (phase + ts)",
  },
  "parallel-work-rework-rate": {
    judges: "1.3",
    unit: "share",
    needs:
      "dispatch START times (log-dispatch is PostToolUse only) + a rework marker on model-runs",
  },
};
export const ADOPTION_PHASES = ["baseline", "post"];

// Validate + shape one adoption measurement. Throws on an unknown metric/phase or a
// non-finite value — a metric name typo must never silently create a new series.
export function adoptionData(f = {}) {
  if (!(f.metric in ADOPTION_METRICS))
    throw new Error(
      `unknown adoption metric "${f.metric}" (one of: ${Object.keys(ADOPTION_METRICS).join(", ")})`,
    );
  const phase = f.phase ?? "post";
  if (!ADOPTION_PHASES.includes(phase))
    throw new Error(`--phase must be one of: ${ADOPTION_PHASES.join(", ")}`);
  const value = Number(f.value);
  if (!Number.isFinite(value))
    throw new Error(`--value must be a finite number (got "${f.value}")`);
  const n = f.n === undefined ? undefined : Number(f.n);
  if (n !== undefined && (!Number.isFinite(n) || n <= 0))
    throw new Error(`--n must be a positive sample size (got "${f.n}")`);
  return {
    metric: f.metric,
    value,
    phase,
    item: f.item ?? "",
    ...(n !== undefined ? { n } : {}),
    ...(f.note ? { note: f.note } : {}),
  };
}
// Written even when HARNESS_TELEMETRY is off (the mandatory floor; harness insights log locally too);
// only HARNESS_TELEMETRY=none stops them too. Everything else is toggle-gated.
export const MANDATORY_KINDS = new Set(["mcp"]);
export const MATCHES = ["direct", "partial", "none"];

// Agent-performance vocabularies (the `agent` kind). The reasonCode is the payload
// that drives improvement: recurring codes say exactly what to strengthen in the
// persona/knowledge. Civi codes = design failure modes; Jen codes reuse the
// art-investigate catalogue; Dani codes = store-presence/positioning failure
// modes. Unknown codes coerce to "other" (never throw). Jen's `composition`: value structure /
// hotspot / hierarchy off the reference (jen-value-map.mjs).
export const AGENT_OUTCOMES = EVENT_ENUMS.agent.outcome;
export const REASON_CODES = reasonCodeTable(); // each persona's reasonCodes in the registry
export const codeFor = (agent, code) => {
  if (!code) return "";
  const allowed = REASON_CODES[agent] ?? [];
  return allowed.includes(code) ? code : "other";
};

// The usage switch (HARNESS_TELEMETRY, lib/telemetry-switch.mjs) plus the two independent sharing
// switches (`lessons`, `insights`: lib/share-switches.mjs), all from the resolved config (project
// .env, .env.local, the main checkout, the publisher file, the OS env), default ON. `collection`
// and `autosend` follow HARNESS_TELEMETRY only. Switch warnings feed the session banner. This runs inside EVERY
// PreToolUse/PostToolUse hook that logs an event, so it must never throw and never print: a broken
// publisher file keeps collection LOCAL and turns upload OFF (fail closed on egress) until the
// session banner's error is fixed. A copy of process.env is used so resolution never mutates it.
export function loadFlags(root = ".", env = { ...process.env }) {
  try {
    loadEnvInto(root, env, { warn: () => {} });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return {
      collection: true,
      autosend: false,
      on: true,
      none: false,
      deprecated: [],
      lessons: false,
      insights: false,
      configError: true,
    };
  }
  const sw = telemetrySwitch(env);
  return {
    collection: sw.on,
    autosend: sw.on,
    on: sw.on,
    none: sw.none,
    deprecated: sw.deprecated,
    ...(sw.unknown ? { unknown: true } : {}),
    ...shareFlags(env),
  };
}
export const collectionEnabled = (root = ".", env) => loadFlags(root, env).collection;
export const autosendEnabled = (root = ".", env) => loadFlags(root, env).autosend;

const EMPTY_CTX = { engine: "", genre: "", lane: "", stage: "" };

// Genre always ships as a string. Some ledgers hold an object (`{primary, secondary}`, the
// tactics-game fixture shape), which central stored as "[object Object]" or dropped; its `primary` is the id.
export const genreString = (g) =>
  typeof g === "string" ? g : g && typeof g === "object" ? String(g.primary ?? g.id ?? "") : "";

// Cross-cutting dimensions stamped on every event so the store is a flat,
// group-by-able table (engine / genre / lane / stage) with no joins. Best-effort:
// never throws — a logger must not crash its caller.
export function readContext(root = ".", fsLike = nodeFs) {
  const out = { ...EMPTY_CTX };
  try {
    const p = resolveRead(nodePath.join(root, SCOPE_STATE));
    if (fsLike.existsSync(p)) {
      const s = JSON.parse(fsLike.readFileSync(p, "utf8"));
      out.engine = s.engine?.engine ?? "";
      out.lane = s.lane ?? "production";
      out.stage = s.stage ?? "";
      out.genre = genreString(s.designIntent?.genre ?? s.project?.genre);
    }
    if (!out.genre) {
      const gp = resolveRead(nodePath.join(root, GAME_PILLARS));
      if (fsLike.existsSync(gp)) {
        const g = JSON.parse(fsLike.readFileSync(gp, "utf8"));
        out.genre = genreString(g.genre ?? g.genreId);
      }
    }
  } catch {
    /* context is best-effort; keep the empty/partial ctx */
  }
  return out;
}

export function makeEvent(kind, data = {}, { ctx, now = () => new Date().toISOString() } = {}) {
  if (!KINDS.includes(kind))
    throw new Error(`unknown telemetry kind "${kind}" (one of: ${KINDS.join(", ")})`);
  return { ts: now(), kind, ctx: ctx ?? { ...EMPTY_CTX }, ...data };
}

// Append one event — UNLESS it is a toggle-gated kind and collection is off (then
// returns null, written nothing). Mandatory kinds always write. `ctx` is stamped
// from scope-state unless the caller passed `data.ctx`. Never throws on a disabled
// flag. Mirrors cost-ledger/harness-insights append shape (injectable fsLike).
//
// `root` defaults to the HARNESS INSTALLATION root, not "." — this is a WRITE that does
// `mkdirSync(recursive)`, and its hottest callers are hooks (log-mcp, log-dispatch,
// logHookGateEvent), whose cwd is the triggering tool call's directory rather than the
// repo root. A "." default therefore scattered `.playdreams/var/tracking/` trees through
// the project. See paths.mjs HARNESS_ROOT.
//
// TEST ISOLATION — the flip side of that default, and why the guard below exists. A hook
// spawned by a hook test inherits neither a root nor a usable cwd, so it wrote its
// `hookgate` row into the HARNESS'S OWN production log while the tmp dir the test meant to
// use got rmSync'd. 96% of this repo's recorded gate blocks turned out to be fixture paths,
// and the friction view was measuring the test suite.
//
// The signal is NODE_TEST_CONTEXT, which Node's own test runner stamps on every test-file
// process and which any child the test spawns inherits — so a hook under `node --test` is
// identifiable with nothing for a test author to remember, and nothing for a NEW test to
// forget. Deliberately an OFF SWITCH, NOT A REDIRECT: no destination can be named, so
// production has no way to divert its telemetry somewhere no report will look. The one
// reachable state is "not written", which every view already reports as absence rather than
// as good news. It is also narrow — it fires only on a REAL-filesystem append into the
// harness installation this module was loaded from, so a test that DIRECTS telemetry at its
// own fixture root (or injects an fs double) still gets its events. Silent by construction:
// a PreToolUse hook may write neither stdout (it corrupts the deny payload) nor stderr
// (the deny-contract test pins an empty one).
// A child spawned through spawnEnvForTests (lib/test-tmp.mjs) has NODE_TEST_CONTEXT stripped so a
// nested `node --test` still reports failures; it carries PLAYDREAMS_TEST_CHILD instead.
const writesIntoOwnRepoUnderTest = (root, fsLike) =>
  !!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD) &&
  fsLike === nodeFs &&
  nodePath.resolve(root) === nodePath.resolve(HARNESS_ROOT);

export function appendEvent(
  kind,
  data = {},
  { fsLike = nodeFs, root = HARNESS_ROOT, env, now } = {},
) {
  if (writesIntoOwnRepoUnderTest(root, fsLike)) return null;
  const f = loadFlags(root, env);
  if (f.none || (!MANDATORY_KINDS.has(kind) && !f.collection)) return null;
  const { ctx: passedCtx, ...rest } = data;
  const ctx = passedCtx ?? readContext(root, fsLike);
  // Unknown outcome/verdict values become `other` + a capped `note` (lib/telemetry-enums.mjs).
  const entry = makeEvent(kind, normalizeEnums(kind, rest), { ctx, now });
  // The release that produced the row (Phase 2.1, lib/row-stamp.mjs); a caller's value is kept.
  entry.harnessVersion ??= harnessVersionOf(root, fsLike);
  entry.eventId ||= newEventId(); // stable identity for central dedupe (lib/telemetry-ids.mjs)
  const dir = nodePath.join(root, TRACKING_DIR);
  fsLike.mkdirSync(dir, { recursive: true });
  fsLike.appendFileSync(nodePath.join(root, TELEMETRY_LOG), JSON.stringify(entry) + "\n");
  return entry;
}

export function readEvents(path = TELEMETRY_LOG) {
  if (!nodeFs.existsSync(path)) return [];
  return nodeFs
    .readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

// Parse `--flag value` pairs from an argv slice (string flags only).
function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      out[k] = v;
    }
  }
  return out;
}

// CLI:
//   telemetry.mjs event <kind> --json '{...}'     append a typed event
//   telemetry.mjs verdict --server X --tool Y --match direct|partial|none
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "event") {
    const kind = rest[0];
    const f = flags(rest.slice(1));
    let data = {};
    if (f.json) {
      try {
        data = JSON.parse(f.json);
      } catch (e) {
        console.error(`[telemetry] bad --json: ${e.message}`);
        process.exit(2);
      }
    }
    const e = appendEvent(kind, data);
    console.log(
      e ? `[telemetry] ${e.kind} logged` : `[telemetry] ${kind} skipped (collection off)`,
    );
  } else if (cmd === "verdict") {
    const f = flags(rest);
    if (!MATCHES.includes(f.match)) {
      console.error(`[telemetry] --match must be one of: ${MATCHES.join(", ")}`);
      process.exit(2);
    }
    // --query (optional): WHAT was asked (e.g. the recipe topic) — a none/partial
    // verdict with a query is what makes the B5 recipe-gap backlog rankable
    // (telemetry-report.mjs --gaps). Omitted -> field omitted (old rows unchanged).
    // --session (optional, defaulted from the runtime): the same field log-mcp.mjs stamps, so an
    // agent-declared verdict is attributable to a session like the auto ones — that is what lets
    // skill-gap-detect.mjs require repetition ACROSS sessions rather than within one.
    const session =
      f.session && f.session !== "true" ? f.session : (process.env.CLAUDE_SESSION_ID ?? "");
    const e = appendEvent("mcp", {
      server: f.server ?? "",
      tool: f.tool ?? "",
      class: mcpClass(f.server, f.tool),
      match: f.match,
      ...(f.query && f.query !== "true" ? { query: f.query } : {}),
      ...(session ? { session } : {}),
    });
    console.log(`[telemetry] mcp verdict ${e.server}/${e.tool}: ${e.match}`);
  } else if (cmd === "agent") {
    // A gate/review verdict persisted; revised/rejected need a code (lib/outcome-reason.mjs).
    const f = flags(rest);
    const why = agentOutcomeRefusal(f, [cmd, ...rest], AGENT_OUTCOMES, REASON_CODES);
    if (why) {
      console.error(`[telemetry] ${why}`);
      process.exit(2);
    }
    const e = appendEvent("agent", {
      agent: f.agent ?? "",
      mode: f.mode ?? "dispatch",
      deliverable: f.deliverable ?? "",
      outcome: f.outcome,
      attempt: f.attempt ? Number(f.attempt) : 1,
      reasonCode: codeFor(f.agent, f.reason),
      model: f.model ?? "",
      // Optional attribution (agent base/role-layer plan 10.2): absent on older rows.
      ...attributionFromFlags(f),
    });
    console.log(
      e
        ? `[telemetry] agent ${e.agent} ${e.deliverable}: ${e.outcome}${e.reasonCode ? ` (${e.reasonCode})` : ""}`
        : "[telemetry] agent skipped (collection off)",
    );
  } else if (cmd === "adoption") {
    // Records ONE measured adoption metric — the before/after evidence that an
    // adopted item helped. e.g. adoption --metric capture-flake-rate --value 0.18
    // --phase baseline --item 1.2 --n 40. Measure it; never estimate it.
    const f = flags(rest);
    let data;
    try {
      data = adoptionData(f);
    } catch (err) {
      console.error(`[telemetry] ${err.message}`);
      process.exit(2);
    }
    const e = appendEvent("adoption", data);
    console.log(
      e
        ? `[telemetry] adoption ${e.metric} ${e.phase}=${e.value}${e.item ? ` (item ${e.item})` : ""}`
        : "[telemetry] adoption skipped (collection off)",
    );
  } else if (cmd === "tool-run") {
    // One harness tool run, from a command file's inline !`…` line (plan Wave 2.3). Its stdout is
    // injected into the command's prompt and a non-zero exit ABORTS the command, so this verb
    // prints nothing and always exits 0. Only an id-shaped --name is kept; nothing else is read.
    try {
      const f = flags(rest);
      const name = /^[A-Za-z0-9_.:-]{1,80}$/.test(f.name ?? "") ? f.name : "other";
      appendEvent("tool-run", { via: f.via ?? "command", name, outcome: f.outcome ?? "ok" });
    } catch {
      /* telemetry never breaks the command it observes */
    }
    process.exit(0);
  } else if (cmd === "companion-resp") {
    // Records how a companion round was answered, completing the channel mix.
    // companion-resp --channel prompt --scope round-5 [--usedOption false]
    const f = flags(rest);
    const e = appendEvent("companion", {
      action: "respond",
      channel: f.channel ?? "prompt",
      scope: f.scope ?? "",
      usedOption: f.usedOption === "true",
    });
    console.log(
      e
        ? `[telemetry] companion respond via ${e.channel}: ${e.scope}`
        : "[telemetry] companion skipped (collection off)",
    );
  } else {
    const help = cmd === "--help" || cmd === "-h"; // usage on stdout, exit 0, nothing logged
    const say = help ? console.log : console.error;
    say("usage: telemetry.mjs event <kind> --json '{...}'");
    say("       telemetry.mjs verdict --server X --tool Y --match direct|partial|none");
    say(
      `       telemetry.mjs agent --agent ${Object.keys(REASON_CODES).join("|")} --deliverable D --outcome accepted|revised|rejected [--reason CODE (required unless accepted)] [--attempt N] [--mode adopt|dispatch] [--rev-source S --ref R --role-rev H --base-rev H --deps-rev H --local-rev H]`,
    );
    say("       telemetry.mjs tool-run --via command --name <cmd> (silent, exit 0)");
    say(
      "       telemetry.mjs companion-resp --channel prompt|companion --scope S [--usedOption true|false]",
    );
    say(
      `       telemetry.mjs adoption --metric ${Object.keys(ADOPTION_METRICS).join("|")} --value N [--phase baseline|post] [--item 1.2] [--n N] [--note "…"]`,
    );
    if (help) process.exit(0);
    process.exit(2);
  }
}
