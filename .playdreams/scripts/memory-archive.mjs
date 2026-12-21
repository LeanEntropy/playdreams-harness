#!/usr/bin/env node
// OWNER-RUN ARCHIVAL of dead persona-log records (lib/memory-archive.mjs plans it). Two steps:
//
//   memory-archive.mjs --agent civi|jen|dani [--root <dir>] [--now <ISO>]
//       dry run: prints `base <sha12>`, the move/blocked table and both diffs; writes nothing
//   memory-archive.mjs --agent civi --apply --base <sha12> --by <owner|user|director> [--root] [--now]
//       under the EXCLUSIVE lock on <log>, with each file re-read right before it is replaced (a
//       held lock or a log that changed underneath -> UNVERIFIABLE, retry): re-reads the log,
//       refuses if it no longer hashes to <base>, then appends to the archive FIRST and rewrites
//       the log SECOND. The re-read is not an atomic CAS: a /learn append landing inside the
//       re-read-to-rename window (only possible once the lock has already failed) is dropped by
//       the rewrite — detected and restored by `lesson-propose.mjs reconcile`.
//   memory-archive.mjs --break-lock <log-or-lock-path>
//       OPERATOR OVERRIDE: remove a wedged lock whatever its owner; prints the pid/host/age removed
//
// Archive-before-log: a crash in between leaves a record in both places, never in neither, and
// the next pass finishes it (an id already archived is removed without being appended again).
// Moving only records replay already drops keeps the replay block byte-identical (tested).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LESSON_ROUTES, mayApprove, renderDiff, routeFor } from "./lesson-routes.mjs";
import { archivePathFor, logBaseOf, planArchive } from "./lib/memory-archive.mjs";
import { breakLock, withLock } from "./lib/memory-lock.mjs";
import { guardedReplace, LogConflictError } from "./lib/persona-log-write.mjs";
import { personaIds } from "./lib/roles.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "memory-archive";
export const AGENTS = personaIds();
const UNIT = "record(s)";

const readText = (p, fsLike) => (fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : "");
export const baseHash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);

function planFor(agent, root, now, fsLike = nodeFs) {
  const route = LESSON_ROUTES[agent];
  const logAbs = join(root, route.destination);
  const archRel = archivePathFor(route.destination);
  const archAbs = join(root, archRel);
  const logText = readText(logAbs, fsLike);
  const archiveText = readText(archAbs, fsLike);
  const plan = planArchive({
    logText,
    archiveText,
    logBase: logBaseOf(route.destination),
    logRel: route.destination,
    numbered: !!route.numbered,
    now,
  });
  return { route, logAbs, archRel, archAbs, logText, archiveText, plan };
}

function table(plan) {
  const rows = plan.move.map((m) => `  move     ${m.record.id}  ${m.reason}`);
  for (const b of plan.blocked) rows.push(`  blocked  ${b.id}  ${b.reason} — ${b.detail}`);
  return rows.length ? rows : ["  (no expired, superseded or duplicate records)"];
}

function outcome(p, applied) {
  const { plan } = p;
  const total = plan.keep.length + plan.move.length;
  if (plan.lintErrors.length)
    return unverifiable(
      `the log fails its record lint — nothing archived: ${plan.blocked[0].detail}`,
      {
        unit: UNIT,
      },
    );
  if (!plan.move.length)
    return unverifiable("nothing eligible to archive", { of: total, unit: UNIT });
  return verdict({
    status: "pass",
    checked: total,
    of: total,
    unit: UNIT,
    detail: `${plan.move.length} ${applied ? "archived" : "eligible — dry run, nothing written"}, ${plan.blocked.length} blocked`,
  });
}

/** Returns `{ lines, verdict }`; throws on a refused apply (the entry turns that into `fail`). */
export function runArchive({
  agent,
  root = HARNESS_ROOT,
  now = new Date().toISOString(),
  apply,
  base,
  by,
  fsLike = nodeFs,
  lockOpts = {},
}) {
  if (!AGENTS.includes(agent)) throw new Error(`--agent must be one of: ${AGENTS.join(", ")}`);
  if (!apply) {
    const p = planFor(agent, root, now);
    if (!p.logText)
      return {
        lines: [],
        verdict: unverifiable(`no log at ${p.route.destination}`, { unit: UNIT }),
      };
    const lines = [`base ${baseHash(p.logText)}`, ...table(p.plan)];
    if (p.plan.move.length) {
      lines.push(renderDiff(p.route.destination, p.logText, p.plan.nextLog));
      if (p.plan.archiveAppend)
        lines.push(renderDiff(p.archRel, p.archiveText, p.archiveText + p.plan.archiveAppend));
      lines.push(
        `apply: node .playdreams/scripts/memory-archive.mjs --agent ${agent} --apply --base ${baseHash(p.logText)} --by ${p.route.owner}`,
      );
    }
    return { lines, verdict: outcome(p, false) };
  }
  if (!mayApprove(routeFor(agent), by))
    throw new Error(
      `--by ${by ?? "(none)"} may not archive ${agent}'s log (owner ${agent}, or user|director)`,
    );
  if (!base) throw new Error("--apply needs --base <sha12> from the dry run");
  const logAbs = join(root, LESSON_ROUTES[agent].destination);
  const r = withLock(
    logAbs,
    () => {
      const p = planFor(agent, root, now, fsLike);
      if (baseHash(p.logText) !== base)
        throw new Error(
          `log moved since the dry run (base ${base}, now ${baseHash(p.logText)}) — run the dry run again`,
        );
      // Guarded replace (lib/persona-log-write.mjs): both files must still hold what the plan was
      // derived from — checked up front so a conflict writes nothing — and each write is verified.
      // A conflict between the two writes leaves records in both files, which the next pass
      // finishes (already-archived ids are not appended twice). Moved records reach the archive
      // BEFORE the log rewrite, so an append this rewrite drops is an approved lesson that
      // `reconcile` restores, never an archived record.
      const nowLog = readText(p.logAbs, fsLike);
      if (nowLog !== p.logText || readText(p.archAbs, fsLike) !== p.archiveText)
        throw new LogConflictError(p.route.destination, "before the write");
      const orNull = (t) => (fsLike.existsSync(p.archAbs) ? t : null);
      if (p.plan.archiveAppend)
        guardedReplace(p.archAbs, orNull(p.archiveText), p.archiveText + p.plan.archiveAppend, {
          fsLike,
        });
      if (p.plan.nextLog !== p.logText)
        guardedReplace(p.logAbs, p.logText, p.plan.nextLog, { fsLike });
      return p;
    },
    { fsLike, ...lockOpts, exclusive: true },
  );
  const lines = table(r.value.plan);
  return { lines, verdict: outcome(r.value, true) };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const get = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  // OPERATOR OVERRIDE: remove a wedged `<log>.lock` (only on this explicit flag), naming its owner.
  if (argv.includes("--break-lock")) {
    const target = get("--break-lock");
    if (!target || target.startsWith("--"))
      process.exit(
        report(TOOL, verdict({ status: "fail", reason: "--break-lock <log-or-lock-path>" })),
      );
    const info = breakLock(target);
    if (!info) process.exit(report(TOOL, unverifiable(`no lock at ${target} — nothing removed`)));
    console.log(
      `removed ${info.lock} (pid ${info.pid}, host ${info.host}, age ${Math.round(info.ageMs / 1000)}s)`,
    );
    process.exit(report(TOOL, verdict({ status: "pass", checked: 1, of: 1, unit: "lock" })));
  }
  let out;
  try {
    out = runArchive({
      agent: get("--agent"),
      root: get("--root") ?? HARNESS_ROOT,
      now: get("--now") ?? new Date().toISOString(),
      apply: argv.includes("--apply"),
      base: get("--base"),
      by: get("--by"),
    });
  } catch (e) {
    // A held log lock could not be waited out: the pass did not run (retriable), not a refusal.
    const v = e.retriable
      ? unverifiable(e.message)
      : verdict({ status: "fail", reason: e.message });
    process.exit(report(TOOL, v));
  }
  if (out.lines.length) console.log(out.lines.join("\n"));
  process.exit(report(TOOL, out.verdict));
}
