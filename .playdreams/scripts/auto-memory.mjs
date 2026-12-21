#!/usr/bin/env node
// auto-memory.mjs — Claude Code's auto-memory index for this project: where it is, how full it is,
// and (opt-in) a provably lossless compaction. Deterministic code, never a model. The store belongs
// to Claude Code and this machine, never project truth (_memory-budget.md § auto-memory).
//   --where   print the resolution state and the full directory path (terminal only)
//   --audit [--archive a.md,b.md]   read-only report: sizes, every line classified, parse
//                                   coverage, the plan an --apply would perform and its --base
//   --apply --base <d> [--archive a.md,b.md] [--backup-dir <abs>]   remove byte-exact duplicate
//                                   lines and move the named lines to archive.md — confirmed
//                                   directory, 100% parse coverage and an unchanged base only
//   --prune-backups [--backup-dir <abs>]   keep the 5 newest backups, remove the rest — confirmed
//                                   directory only
import "./lib/script-run.mjs";
import { homedir as osHomedir } from "node:os";
import { pathToFileURL } from "node:url";
import { autoMemoryLimits } from "./lib/auto-memory.mjs";
import { applyCompaction } from "./lib/auto-memory-apply.mjs";
import { buildAudit } from "./lib/auto-memory-audit.mjs";
import { backupRoot, KEEP_BACKUPS, pruneBackups } from "./lib/auto-memory-backup.mjs";
import { CONFIRMED_ENV, resolveAutoMemory, STATES } from "./lib/auto-memory-resolve.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const USAGE =
  "usage: node .playdreams/scripts/auto-memory.mjs --where | --audit [--archive a.md,b.md] | --apply --base <digest> [--archive a.md,b.md] [--backup-dir <abs>] | --prune-backups [--backup-dir <abs>]";

const fmt = (n) => n.toLocaleString("en-US");
const pct = (a, b) => `${Math.round((a / b) * 100)}%`;
const list = (s) =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const flag = (argv, name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

function rowLine(r) {
  const label = r.target ?? "";
  return `  L${r.n} ${String(r.bytes).padStart(5)}B ${r.kind.padEnd(8)} ${label}${r.flag ? `  [${r.flag}]` : ""}`;
}

export function auditLines(a, state, limits, archive) {
  const { bytes, lines } = a.metrics;
  const c = a.checks;
  const p = a.plan;
  const wb = Math.max(0, Math.floor(limits.maxBytes * limits.warnAt) - bytes);
  const wl = Math.max(0, Math.floor(limits.maxLines * limits.warnAt) - lines);
  const out = [
    `[auto-memory] state: ${state}`,
    `[auto-memory] index: ${fmt(bytes)} bytes / ${fmt(limits.maxBytes)} (${pct(bytes, limits.maxBytes)}), ${lines} / ${limits.maxLines} lines (${pct(lines, limits.maxLines)})`,
    `[auto-memory] headroom before warnAt (${pct(limits.warnAt, 1)}): ${fmt(wb)} bytes, ${wl} lines`,
    `[auto-memory] parse coverage: ${(c.coverage * 100).toFixed(1)}% (${c.parsed} parsed, ${c.heading} heading, ${c.blank} blank, ${c.unparsed} unparsed)`,
    `[auto-memory] checks: ${c.overBudget} lines >${limits.maxLineBytes}B, ${c.exactDuplicate} exact-duplicate, ${c.sameTarget} same-target, ${c.missing} missing, ${c.unverifiable} unverifiable`,
    "[auto-memory] rule: one line per entry, <= 120 bytes; fold related facts into one entry and topic file",
    "[auto-memory] largest lines:",
    ...a.largest.map(rowLine),
    "[auto-memory] lines:",
    ...a.rows.map(rowLine),
  ];
  const parts = [];
  if (p.removeDuplicates.length)
    parts.push(
      `remove ${p.removeDuplicates.length} duplicate line${p.removeDuplicates.length === 1 ? "" : "s"}`,
    );
  if (p.move.length)
    parts.push(`move ${p.move.length} line${p.move.length === 1 ? "" : "s"} to archive.md`);
  if (p.addPointer) parts.push("add the pointer line");
  out.push(`[auto-memory] plan: ${parts.length ? parts.join(", ") : "nothing to do"}`);
  if (p.alreadyArchived.length)
    out.push(`[auto-memory] already archived: ${p.alreadyArchived.join(", ")}`);
  for (const r of p.refused) out.push(`[auto-memory] refused: ${r}`);
  const sel = archive.length ? ` --archive ${archive.join(",")}` : "";
  out.push(
    `[auto-memory] base ${a.base} — apply: node .playdreams/scripts/auto-memory.mjs --apply --base ${a.base}${sel}`,
  );
  return out;
}

function audit(r, argv, root, io) {
  if (!r.dir) return report("auto-memory", unverifiable(`no directory resolved (${r.state})`), io);
  const limits = autoMemoryLimits(root);
  const archive = list(flag(argv, "--archive"));
  const a = buildAudit({ dir: r.dir, limits, archive });
  if (!a.ok) return report("auto-memory", unverifiable(a.reason), io);
  if (a.metrics.lines === 0) return report("auto-memory", unverifiable("MEMORY.md is empty"), io);
  for (const l of auditLines(a, r.state, limits, archive)) io.log(l);
  const n = a.metrics.lines;
  return report(
    "auto-memory",
    verdict({ status: "pass", checked: n, of: n, unit: "index line(s)" }),
    io,
  );
}

function where(r, io) {
  io.log(`[auto-memory] state: ${r.state}`);
  if (r.dir) io.log(`[auto-memory] directory: ${r.dir}`);
  for (const n of r.notes) io.log(`[auto-memory] note: ${n}`);
  if (r.state !== STATES.confirmed && r.state !== STATES.disabled)
    io.log(
      `[auto-memory] to confirm: set ${CONFIRMED_ENV} in the "env" block of .claude/settings.local.json to the directory you verified`,
    );
  if (!r.dir) return report("auto-memory", unverifiable(`no directory resolved (${r.state})`), io);
  return report(
    "auto-memory",
    verdict({ status: "pass", checked: 1, of: 1, unit: "directory" }),
    io,
  );
}

function apply(r, argv, root, io) {
  const base = flag(argv, "--base");
  const fail = (reason) => report("auto-memory", verdict({ status: "fail", reason }), io);
  if (!base) return fail("--base <digest> from --audit is required");
  if (!r.dir) return fail(`no directory resolved (${r.state})`);
  let res;
  try {
    res = applyCompaction({
      state: r.state,
      dir: r.dir,
      base,
      archive: list(flag(argv, "--archive")),
      limits: autoMemoryLimits(root),
      backupDir: flag(argv, "--backup-dir"),
      log: (l) => io.log(l),
    });
  } catch (err) {
    return fail(err.message);
  }
  if (res.status === "noop")
    io.log("[auto-memory] nothing to apply — the index already matches the plan");
  if (res.status === "applied") {
    io.log(`[auto-memory] applied; backup: ${res.backup}`);
    for (const l of res.budget) io.log(l);
  }
  if (res.status === "refused" || res.status === "interrupted") return fail(res.reason);
  return report("auto-memory", verdict({ status: "pass", checked: 1, of: 1, unit: "index" }), io);
}

function pruneBackupsCmd(r, argv, io) {
  // Deleting backups is a write to the store: the same gate as --apply, whatever --backup-dir says.
  if (r.state !== STATES.confirmed) {
    const reason = `the directory is "${r.state}" — only a confirmed directory (${CONFIRMED_ENV}) authorises --prune-backups`;
    return report("auto-memory", verdict({ status: "fail", reason }), io);
  }
  const fail = (reason) => report("auto-memory", verdict({ status: "fail", reason }), io);
  let outcomes;
  try {
    outcomes = pruneBackups(backupRoot(r.dir, flag(argv, "--backup-dir")), { keep: KEEP_BACKUPS });
  } catch (err) {
    return fail(err.message); // refused before any delete
  }
  const removed = outcomes.filter((o) => o.removed);
  const stuck = outcomes.filter((o) => !o.removed);
  for (const o of removed) io.log(`[auto-memory] removed ${o.base}`);
  for (const o of stuck) io.log(`[auto-memory] not removed ${o.base} — ${o.error}`);
  io.log(`[auto-memory] removed ${removed.length} backup(s); kept the newest ${KEEP_BACKUPS}`);
  if (stuck.length) return fail(`${stuck.length} backup folder(s) could not be removed`);
  const n = outcomes.length;
  if (!n) return 0; // nothing beyond the newest KEEP_BACKUPS: a true non-event
  return report(
    "auto-memory",
    verdict({ status: "pass", checked: n, of: n, unit: "backup(s)" }),
    io,
  );
}

export function main(
  argv,
  { root = process.cwd(), env = process.env, homedir = osHomedir(), io = console } = {},
) {
  const r = resolveAutoMemory({ root, env, homedir });
  if (argv.includes("--apply")) return apply(r, argv, root, io);
  if (argv.includes("--prune-backups")) return pruneBackupsCmd(r, argv, io);
  if (argv.includes("--audit")) return audit(r, argv, root, io);
  if (argv.includes("--where")) return where(r, io);
  io.error(USAGE);
  return 2;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exit(main(process.argv.slice(2)));
}
