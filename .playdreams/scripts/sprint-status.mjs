#!/usr/bin/env node
// sprint-status — the ONLY safe writer for a GDS `sprint-status.yaml` (G4c), and the shared lock +
// atomic-write helpers (withFileLock / writeFileAtomic) half the scripts import.
//
// The GDS production half (stories, sprint, dev-story, code-review) is RETIRED (plan 8.3): nothing
// routes to it. The writer stays for a legacy story already in flight at upgrade
// (migrations/gds-stories.mjs bridges it into a plan) and for a downgrade.
//
// The vendored story steps did a full-file load -> mutate -> save with no
// lock, so two permitted parallel Stage-4 dispatches can lost-update each other. This script
// replaces that with: advisory lock -> read -> LINE-level edit -> unique-temp-write + renameSync.
//
// Why line-level and not a YAML round-trip: the file carries the STATUS DEFINITIONS / WORKFLOW
// NOTES comment blocks the vendored steps require to survive ("preserving ALL comments and
// structure", sync-sprint-status.md:19). Re-serializing YAML would drop them, so we rewrite exactly
// the one entry line we own and leave every other byte untouched.
//
// Atomicity model: temp-write + renameSync (run-web-smoke.mjs:107-109) — NOT scope-state.mjs's
// saveState, which is a plain writeFileSync with no lock and no rename (i.e. not actually atomic).
//
//   node sprint-status.mjs update --file <sprint-status.yaml> --story <key> --status <s> [--json]
//
// Exit 0 = handled (written, or refused as a no-op/regression). Exit 1 = could not write.
import "./lib/script-run.mjs";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { beginFeature } from "./feature-start.mjs";

// Status ladders (from sprint-status-template.yaml:18-27). A write may only move a key FORWARD.
export const STORY_LADDER = ["backlog", "ready-for-dev", "in-progress", "review", "done"];
export const EPIC_LADDER = ["backlog", "in-progress", "done"];
export const RETRO_LADDER = ["optional", "done"];

export function ladderFor(key) {
  if (/-retrospective$/.test(key)) return RETRO_LADDER;
  if (/^epic-\d+$/.test(key)) return EPIC_LADDER;
  return STORY_LADDER;
}

const rank = (ladder, status) => ladder.indexOf(status);

// ── the lock + atomic write (shared by dev-failures.mjs and review-progress.mjs) ──

// Synchronous sleep — the writers are sync CLIs, so we cannot await a timer.
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* SharedArrayBuffer unavailable: spin-free fallback is simply not sleeping */
  }
}

// Advisory cross-process lock: mkdir is atomic on every platform, so exactly one process wins.
// Retries with backoff; breaks a lock older than staleMs (a crashed holder must not wedge the
// harness forever). Returns { ok:true, value } or { ok:false, reason:"lock-timeout" } — the caller
// decides how loud to be. Never throws on contention.
export function withFileLock(
  target,
  fn,
  { retries = 60, backoffMs = 20, staleMs = 30_000, now = Date.now } = {},
) {
  const lock = `${target}.lock`;
  mkdirSync(dirname(target), { recursive: true });
  for (let i = 0; i < retries; i++) {
    try {
      mkdirSync(lock);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (now() - statSync(lock).mtimeMs > staleMs)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        /* the holder released it between our mkdir and our stat — just retry */
      }
      sleepSync(Math.min(backoffMs * (i + 1), 200));
      continue;
    }
    try {
      return { ok: true, value: fn() };
    } finally {
      try {
        rmSync(lock, { recursive: true, force: true });
      } catch {
        /* best-effort release; a leftover dir is broken by the stale check above */
      }
    }
  }
  return { ok: false, reason: "lock-timeout", lock };
}

// Unique temp name + renameSync. The unique suffix (pid + random) is what makes concurrent writers
// impossible to collide on the temp file — the two web runners share a fixed `${target}.tmp` today.
export function writeFileAtomic(target, text) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  writeFileSync(tmp, text);
  try {
    renameSync(tmp, target);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* nothing to clean */
    }
    throw e;
  }
}

// ── the pure core ──

const ENTRY_RE = /^(\s+)([A-Za-z0-9][A-Za-z0-9._-]*):[ \t]*([^\s#]+)[ \t]*(#.*)?$/;

// Index every `key: status` line inside the `development_status:` block. The block runs from that
// header to the first non-indented, non-comment line (the next top-level key).
export function parseDevelopmentStatus(text) {
  const lines = text.split("\n");
  const header = lines.findIndex((l) => /^development_status:/.test(l));
  if (header < 0) return { header: -1, entries: [] };
  const entries = [];
  for (let i = header + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^[^\s#]/.test(line)) break; // a new top-level key ends the block
    const m = ENTRY_RE.exec(line);
    if (m) entries.push({ line: i, indent: m[1], key: m[2], status: m[3], comment: m[4] ?? "" });
  }
  return { header, entries };
}

const renderEntry = (e, status) =>
  `${e.indent}${e.key}: ${status}${e.comment ? ` ${e.comment}` : ""}`;

// Refresh `last_updated:` if the file has one; otherwise insert it right under `generated:`.
// If it has neither, leave the file alone rather than inventing structure.
function touchLastUpdated(lines, stamp) {
  const i = lines.findIndex((l) => /^last_updated:/.test(l));
  if (i >= 0) {
    lines[i] = `last_updated: ${stamp}`;
    return;
  }
  const g = lines.findIndex((l) => /^generated:/.test(l));
  if (g >= 0) lines.splice(g + 1, 0, `last_updated: ${stamp}`);
}

// Pure: given the file text, return the new text (or a refusal). Never regresses a status.
// Epic lift mirrors sync-sprint-status.md:17 — only on `in-progress`, only from `backlog`.
export function applyUpdate(text, { storyKey, status, now = () => new Date() }) {
  const ladder = ladderFor(storyKey);
  if (rank(ladder, status) < 0)
    return { changed: false, reason: "invalid-status", text, valid: ladder };

  const { header, entries } = parseDevelopmentStatus(text);
  if (header < 0) return { changed: false, reason: "no-development-status-block", text };

  const entry = entries.find((e) => e.key === storyKey);
  if (!entry) return { changed: false, reason: "story-not-found", text };

  const from = entry.status;
  const cur = rank(ladder, from);
  // An UNKNOWN current status (cur < 0) has no position on the ladder, so it cannot be compared —
  // let the write through rather than wedging the story.
  if (cur >= 0 && cur >= rank(ladder, status))
    return {
      changed: false,
      reason: cur === rank(ladder, status) ? "already-at-status" : "regression-refused",
      from,
      to: status,
      text,
    };

  const lines = text.split("\n");
  lines[entry.line] = renderEntry(entry, status);

  let epicLifted = null;
  if (status === "in-progress") {
    const n = /^(\d+)-/.exec(storyKey)?.[1];
    const epic = n && entries.find((e) => e.key === `epic-${n}`);
    if (epic && epic.status === "backlog") {
      lines[epic.line] = renderEntry(epic, "in-progress");
      epicLifted = epic.key;
    }
  }

  touchLastUpdated(lines, now().toISOString().slice(0, 10));
  return { changed: true, reason: "updated", from, to: status, epicLifted, text: lines.join("\n") };
}

// ── the I/O shell ──

// Locked, atomic read -> apply -> write. The whole read-modify-write sits INSIDE the lock, which is
// what makes a concurrent update of a different story impossible to lose.
export function updateStory({ file, storyKey, status, now, lock = {} }) {
  const held = withFileLock(
    file,
    () => {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        return { changed: false, reason: "sprint-status-not-found", file };
      }
      const r = applyUpdate(text, { storyKey, status, now });
      if (r.changed) writeFileAtomic(file, r.text);
      const { text: _drop, ...rest } = r;
      return { ...rest, file, storyKey };
    },
    lock,
  );
  return held.ok ? held.value : { changed: false, reason: held.reason, file, storyKey };
}

const HARD_FAIL = new Set(["lock-timeout", "sprint-status-not-found", "invalid-status"]);

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv[0] !== "update" || !flag("file") || !flag("story") || !flag("status")) {
    console.error(
      "usage: node sprint-status.mjs update --file <sprint-status.yaml> --story <key> --status <backlog|ready-for-dev|in-progress|review|done>",
    );
    process.exit(1);
  }
  const res = updateStory({
    file: flag("file"),
    storyKey: flag("story"),
    status: flag("status"),
  });
  // A story entering in-progress IS a production feature starting: set the ledger feature and stamp
  // its UI baseline (feature-start.mjs; no-op for prototype/web/no ledger). Never traps the dispatch.
  if (res.changed && flag("status") === "in-progress") {
    try {
      res.feature = beginFeature(process.cwd(), flag("story"));
    } catch (e) {
      res.feature = { started: false, reason: `feature start failed: ${e?.message ?? e}` };
    }
  }
  console.log(JSON.stringify(res, null, 2));
  // A refusal (already-at-status / regression-refused / story-not-found) is a HANDLED no-op, not an
  // error — exit 0 so it never traps a dispatch. Only a real write failure exits 1.
  process.exit(HARD_FAIL.has(res.reason) ? 1 : 0);
}
