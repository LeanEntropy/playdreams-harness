#!/usr/bin/env node
// design-ruling — numbered RULINGS in the design log: parse, duplicates, a locked allocator, and the
// "this commit drops committed rulings" check the commit gate runs (hooks/design-log-commit-gate.mjs).
//
// Some projects number rulings as one global sequence across design-log entries (`337. Throws cost
// stamina.`, `- **1214 — …**`, `Ruling 340: …`). Parallel lanes picked "the last number + 1" by eye
// and collided (337 twice, two minutes apart); a lane whose working copy was behind HEAD deleted
// other lanes' committed rulings in its next pathspec commit. design-number.mjs covers D-NNNN only.
//
//   node design-ruling.mjs next  [--root <dir>] [--json]   # reserve and print the next number (exit 2, no number, when the lock is unobtainable)
//   node design-ruling.mjs peek  [--root <dir>]             # highest known, read-only
//   node design-ruling.mjs check [--root <dir>]             # duplicates: exit 1 when any
//
// `next` takes max(working copy, HEAD's committed log, the reservation) + 1 under a lock. The
// reservation lives in the git COMMON dir (<.git>/playdreams/design-rulings.json), so every linked
// worktree shares it; outside git it falls back to var/state. KNOWN MISS: a numbered list that
// starts at 1 inside a section reads as an ordinary list, never as rulings (so a log whose first
// entry rules 1, 2, 3 has those three unchecked); the reservation still keeps allocation correct.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { DESIGN_LOG, readJsonSafe, resolveRead, STATE_DIR } from "./paths.mjs";
import { withFileLock, writeFileAtomic } from "./sprint-status.mjs";
import { EXIT } from "./verdict.mjs";

const NUMBERED = /^(\d{1,5})\.\s+\S/;
const BOLD_BULLET = /^\s*[-*+]\s+\*\*(\d{1,5})\b\s*\**\s*(?:[—–:.)]|-{1,2}\s)/;
const NAMED = /^\s*(?:[-*+]\s+)?(?:\*\*)?ruling\s+#?(\d{1,5})\b/i;
const HEADING = /^#{1,6}\s/;

/** Every ruling DEFINED in `text`: [{ n, line, text }] (line is 1-based). */
export function parseRulings(text = "") {
  const out = [];
  let run = null; // the section's current numbered run: { last, ordinary }
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      if (HEADING.test(raw)) run = null;
      const num = NUMBERED.exec(raw);
      if (num) {
        const n = Number(num[1]);
        if (n === 1) run = { last: 1, ordinary: true };
        else if (run && n === run.last + 1) run.last = n;
        else run = { last: n, ordinary: false };
        if (!run.ordinary) out.push({ n, line: i + 1, text: raw.trim() });
        return;
      }
      const m = BOLD_BULLET.exec(raw) ?? NAMED.exec(raw);
      if (m) out.push({ n: Number(m[1]), line: i + 1, text: raw.trim() });
    });
  return out;
}

/** Numbers defined more than once: [{ n, lines: [{ line, text }] }], ascending. */
export function duplicateRulings(text) {
  const by = new Map();
  for (const r of parseRulings(text)) by.set(r.n, [...(by.get(r.n) ?? []), r]);
  return [...by]
    .filter(([, rs]) => rs.length > 1)
    .map(([n, rs]) => ({ n, lines: rs.map(({ line, text: t }) => ({ line, text: t })) }))
    .sort((a, b) => a.n - b.n);
}

/** Rulings defined in `before` (HEAD) whose number `after` no longer defines. */
export function droppedRulings(before, after) {
  const kept = new Set(parseRulings(after).map((r) => r.n));
  return parseRulings(before).filter((r) => !kept.has(r.n));
}

/** Duplicates `after` has that `before` did not (a commit must not introduce one). */
export function newDuplicates(before, after) {
  const old = new Set(duplicateRulings(before).map((d) => d.n));
  return duplicateRulings(after).filter((d) => !old.has(d.n));
}

const highest = (text) => Math.max(0, ...parseRulings(text).map((r) => r.n));

function gitOut(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/** The reservation file: in the git common dir (shared by worktrees), else var/state. */
export function reservationFile(root) {
  const common = gitOut(["rev-parse", "--git-common-dir"], root)?.trim();
  if (!common) return join(root, STATE_DIR, "design-rulings.json");
  return join(
    isAbsolute(common) ? common : join(root, common),
    "playdreams",
    "design-rulings.json",
  );
}

/** The committed log at HEAD ("" when none), for a log at `logFile` inside `root`. */
export function headLog(root, logFile) {
  const rel = relative(root, logFile).split("\\").join("/");
  return gitOut(["show", `HEAD:${rel}`], root) ?? "";
}

export function highWater({
  root = ".",
  logFile = resolveRead(join(root, DESIGN_LOG)),
  file,
} = {}) {
  const work = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
  const reserved = Number(readJsonSafe(file ?? reservationFile(root), {})?.reserved) || 0;
  return Math.max(highest(work), highest(headLog(root, logFile)), reserved);
}

/**
 * Reserve the next free ruling number: { value, locked: true }. A number is only ever handed out
 * once its reservation is written; when the lock cannot be taken (withFileLock's bounded retries
 * exhausted) the result is { value: null, locked: false, lock } — never an unreserved guess, which
 * two callers would both receive. `lock` passes withFileLock's retry options through.
 */
export function nextRuling({
  root = ".",
  logFile = resolveRead(join(root, DESIGN_LOG)),
  lock,
} = {}) {
  const file = reservationFile(root);
  const held = withFileLock(
    file,
    () => {
      const value = highWater({ root, logFile, file }) + 1;
      const body = { version: 1, reserved: value, updatedAt: new Date().toISOString() };
      writeFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`);
      return { value, locked: true };
    },
    lock,
  );
  if (held.ok) return held.value;
  return { value: null, locked: false, lock: held.reason };
}

export function main(argv = process.argv.slice(2), { lock } = {}) {
  const i = argv.indexOf("--root");
  const root = i >= 0 && argv[i + 1] ? argv[i + 1] : process.cwd();
  const logFile = resolveRead(join(root, DESIGN_LOG));
  const cmd = argv[0];
  if (cmd === "next") {
    const r = nextRuling({ root, logFile, lock });
    if (!r.locked) {
      process.stderr.write(
        `design-ruling: could not reserve a ruling number (${r.lock} on ${reservationFile(root)}.lock); retry, and never number by eye
`,
      );
      return EXIT.unverifiable;
    }
    process.stdout.write(`${argv.includes("--json") ? JSON.stringify(r) : r.value}\n`);
    return EXIT.pass;
  }
  if (cmd === "peek") {
    process.stdout.write(`${highWater({ root, logFile })}\n`);
    return EXIT.pass;
  }
  if (cmd === "check") {
    const text = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
    const dups = duplicateRulings(text);
    for (const d of dups)
      process.stdout.write(
        `duplicate ruling ${d.n}: lines ${d.lines.map((l) => l.line).join(", ")}\n`,
      );
    if (!dups.length) process.stdout.write(`no duplicate rulings in ${logFile}\n`);
    return dups.length ? EXIT.fail : EXIT.pass;
  }
  process.stderr.write("usage: node design-ruling.mjs <next|peek|check> [--root <dir>] [--json]\n");
  return EXIT.unverifiable; // usage error: 2, the harness convention
}

if (isEntrypoint(import.meta.url)) process.exit(main());
