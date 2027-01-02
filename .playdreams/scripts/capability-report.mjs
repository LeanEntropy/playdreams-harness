// Capability reporting, stage 2 (generalize): the agent's CLI. `show` prints the pending change
// sets with their keys and the rules; `fill` takes the agent's one JSON document and, entirely under
// the state lock, re-checks the key, runs every section 8 check and records the decision (queue
// entries, copy guard, baseline, rev); `status` prints counts and the next send time. Everything is
// local; nothing is sent from here. State lives at the main checkout. Never asks the user.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §7, §11, §12 Task 6.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { AREAS } from "./lib/capability-areas.mjs";
import {
  CAPABILITY_LIMITS,
  checkContext,
  checkReport,
  guardPath,
  validateFill,
} from "./lib/capability-check.mjs";
import {
  appendEntries,
  buildRows,
  engineOf,
  readOutbox,
  sendAfterFor,
} from "./lib/capability-outbox.mjs";
import {
  baselineOf,
  pendingSets,
  readState,
  withStateLock,
  writeState,
} from "./lib/capability-state.mjs";
import { mainCheckoutRootFs } from "./lib/env-worktree.mjs";
import { telemetrySwitch } from "./lib/telemetry-switch.mjs";
import { inHarnessRepo } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

export const SHOW_LIMIT = 3;
const MAX_REFUSALS = 3;
const CMD = "node .playdreams/scripts/capability-report.mjs";
const [CAP_MIN, CAP_MAX] = CAPABILITY_LIMITS.capability;
const [APP_MIN, APP_MAX] = CAPABILITY_LIMITS.approach;

export const RULES = Object.freeze([
  "Each set is a group of harness files this project added or changed. A report tells the harness maintainer that a capability exists and roughly how it works, so it can be considered for every project. No code, file name or path leaves.",
  "Read the member files, then decide each set yourself. Never ask the user. Decide from the files.",
  "scope general: useful to any game built with the harness. scope game-specific: only meaningful for this game.",
  "A game-specific entry holds only scope. When every entry is game-specific the set is not suitable for sharing at the harness level (game-specific): nothing is sent and it is recorded locally as not-shareable.",
  `A general entry holds scope, area (one of ${AREAS.join(", ")}), capability (one line, ${CAP_MIN}-${CAP_MAX} characters) and approach (1-${CAPABILITY_LIMITS.sentences} sentences, ${APP_MIN}-${APP_MAX} characters).`,
  "Plain prose only: letters, digits, spaces and the marks period, comma, colon, apostrophe, hyphen, parentheses, exclamation mark and question mark. No quotes, slashes, brackets, braces or code symbols.",
  "Describe the technique, not this game: no game, character, level, scene or feature names; no file names, paths, identifiers, code, branch names or URLs; do not copy text from the changed files.",
  `Answer with one JSON document on stdin (${CMD} fill --stdin) or in a file (${CMD} fill --file <path>): {"set": "<setId>", "key": "<key>", "reports": [1-${CAPABILITY_LIMITS.reports[1]} entries]}.`,
  `Exit 0: recorded. Exit 1: refused, the reasons are printed; reword and fill again (after ${MAX_REFUSALS} refusals the set is withheld). Exit 3: the set changed since show; run show again.`,
]);

const memberLine = (m) => {
  const churn = m.status === "modified" && m.churn != null ? `, ${m.churn} changed` : "";
  return `  ${m.rel} (${m.status}, ${m.lines} lines${churn})`;
};
const byAge = (a, b) =>
  String(a.keySince).localeCompare(String(b.keySince)) || a.area.localeCompare(b.area);

function show(main, o, json) {
  const sets = o.switchOn ? pendingSets(readState(main, o)).sort(byAge).slice(0, SHOW_LIMIT) : [];
  if (json) {
    const view = sets.map((s) => ({
      setId: s.setId,
      key: s.key,
      area: s.area,
      members: s.members.map(({ rel, status, lines, churn }) => ({ rel, status, lines, churn })),
    }));
    o.out(JSON.stringify({ sets: view, rules: RULES }, null, 2));
    return EXIT.pass;
  }
  if (!sets.length) {
    o.out("[capability] no change set is ready to report.");
    return EXIT.pass;
  }
  const lines = [];
  for (const s of sets)
    lines.push(
      `set ${s.setId}`,
      `  key ${s.key}`,
      `  area ${s.area}`,
      ...s.members.map(memberLine),
      "",
    );
  lines.push("Rules:", ...RULES.map((r) => `- ${r}`));
  o.out(lines.join("\n"));
  return EXIT.pass;
}

function writeGuard(main, setId, guard, fsLike) {
  const path = guardPath(main, setId);
  const tmp = `${path}.${process.pid}.tmp`;
  fsLike.mkdirSync(nodePath.dirname(path), { recursive: true });
  const body = { lines: [...guard.lines].sort(), runs: [...guard.runs].sort() };
  fsLike.writeFileSync(tmp, `${JSON.stringify(body)}\n`);
  fsLike.renameSync(tmp, path);
}

/** Section 7: everything between the key check and the state write runs under the state lock. */
function fillLocked(main, doc, o) {
  const state = readState(main, o);
  const area = Object.keys(state?.sets ?? {}).find((a) => state.sets[a]?.setId === doc.set);
  if (!area)
    return {
      code: EXIT.unverifiable,
      msg: [`[capability] unknown set ${doc.set}; run ${CMD} show`],
    };
  const set = state.sets[area];
  if (set.key !== doc.key || !pendingSets(state).some((s) => s.setId === set.setId))
    return {
      code: EXIT.absent,
      msg: [`[capability] set ${doc.set} changed since show; run ${CMD} show`],
    };
  const v = validateFill(doc);
  const general = v.ok ? doc.reports.filter((e) => e.scope === "general") : [];
  let reasons = v.ok ? [] : v.reasons;
  let ctx = null;
  if (general.length) {
    ctx = checkContext(main, set, { fsLike: o.fsLike, guardFrom: "members", ...o.ctxOpts });
    reasons = [...new Set(general.flatMap((e) => checkReport(e, ctx)))];
  }
  const next = structuredClone(state);
  const s = next.sets[area];
  if (reasons.length) {
    s.attempts = (s.attempts ?? 0) + 1;
    s.lastRefusal = reasons[0];
    if (s.attempts >= MAX_REFUSALS) {
      s.decision = "withheld";
      s.baseline = baselineOf(s, "withheld", { now: o.now });
      s.attempts = 0;
    }
    writeState(main, next, o);
    return { code: EXIT.fail, msg: reasons };
  }
  if (general.length) {
    s.rev = (s.rev ?? 0) + 1;
    const rows = buildRows(s, general, { engine: engineOf(main, o), now: o.now });
    const sendAfter = sendAfterFor(o.now, o.randomInt);
    appendEntries(
      main,
      rows.map((row) => ({ sendAfter, setId: s.setId, rev: s.rev, row })),
      o,
    );
    writeGuard(main, s.setId, ctx.guard, o.fsLike);
    s.decision = "reported";
    s.baseline = baselineOf(s, "reported", { now: o.now });
  } else {
    s.decision = "not-shareable";
    s.baseline = baselineOf(s, "not-shareable", { now: o.now });
  }
  s.attempts = 0;
  s.lastRefusal = null;
  writeState(main, next, o);
  const label =
    s.decision === "not-shareable"
      ? "not suitable for sharing at the harness level (game-specific)"
      : s.decision;
  return { code: EXIT.pass, msg: [`[capability] set ${s.setId} recorded as ${label}.`] };
}

function readDoc(argv, o) {
  const i = argv.indexOf("--file");
  let text;
  try {
    if (argv.includes("--stdin")) text = o.readStdin();
    else if (i >= 0 && argv[i + 1]) text = o.fsLike.readFileSync(argv[i + 1], "utf8");
    else return { error: "fill needs --stdin or --file <path>" };
    const doc = JSON.parse(text);
    if (!doc || typeof doc !== "object" || typeof doc.set !== "string")
      return { error: "the document must be an object with set, key and reports" };
    return { doc };
  } catch (err) {
    return { error: `unreadable fill document: ${err.message}` };
  }
}

function fill(main, argv, o) {
  if (!o.switchOn) {
    o.err("[capability] telemetry is off; nothing is recorded.");
    return EXIT.unverifiable;
  }
  const { doc, error } = readDoc(argv, o);
  if (error) {
    o.err(`[capability] ${error}`);
    return EXIT.unverifiable;
  }
  let res;
  try {
    res = o.lock(main, () => fillLocked(main, doc, o), { fsLike: o.fsLike });
  } catch (err) {
    if (err?.name !== "LockBusyError") throw err;
    res = { code: EXIT.absent, msg: [`[capability] the state is busy; run ${CMD} show again`] };
  }
  (res.code === EXIT.pass ? o.out : o.err)(res.msg.join("\n"));
  return res.code;
}

function status(main, o) {
  const state = readState(main, o);
  if (!state) {
    o.out("[capability] no scan recorded yet.");
    return EXIT.pass;
  }
  const counts = {};
  for (const s of Object.values(state.sets ?? {}))
    counts[s.decision] = (counts[s.decision] ?? 0) + 1;
  const done = new Set([...(state.sent ?? []), ...(state.withheldRevs ?? [])]);
  const queued = readOutbox(main, o)
    .filter((e) => !done.has(`${e.setId}:${e.rev}`))
    .map((e) => e.sendAfter)
    .sort();
  const verifiable = state.verifiable === false ? `no (${state.reason ?? "unknown"})` : "yes";
  o.out(
    [
      `[capability] verifiable ${verifiable}; scanned ${state.scannedAt ?? "never"}`,
      `sets: ${
        Object.entries(counts)
          .map(([k, n]) => `${k === "not-shareable" ? "not shareable" : k} ${n}`)
          .join(", ") || "none"
      }`,
      queued.length
        ? `next send after ${queued[0]} (${queued.length} row(s) queued)`
        : "next send: none queued",
    ].join("\n"),
  );
  return EXIT.pass;
}

/** The CLI. Returns the exit code: 0 recorded, 1 refused, 2 usage, 3 stale key. */
export function run(argv, opts = {}) {
  const o = {
    fsLike: nodeFs,
    env: process.env,
    now: Date.now(),
    randomInt: undefined,
    readStdin: () => nodeFs.readFileSync(0, "utf8"),
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
    lock: withStateLock,
    ctxOpts: {},
    ...opts,
  };
  const cwd = opts.cwd ?? process.cwd();
  const main = mainCheckoutRootFs(cwd, o.fsLike, () => {}) ?? cwd;
  o.switchOn = telemetrySwitch(o.env).on;
  const [cmd] = argv;
  if (!["show", "fill", "status"].includes(cmd)) {
    o.err(`usage: ${CMD} show [--json] | fill (--stdin | --file <path>) | status`);
    return EXIT.unverifiable;
  }
  if (inHarnessRepo(main)) {
    o.err("[capability] the harness source repo does not report capabilities.");
    return EXIT.unverifiable;
  }
  if (cmd === "show") return show(main, o, argv.includes("--json"));
  if (cmd === "fill") return fill(main, argv, o);
  return status(main, o);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exitCode = run(process.argv.slice(2));
