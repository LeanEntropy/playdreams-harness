#!/usr/bin/env node
// HOOK-LIVENESS CANARY — heartbeats for the PreToolUse and Stop gates.
//
// The failure this exists for: a runtime stops invoking (or stops honouring) the
// PreToolUse hook and EVERY gate fails open AT ONCE, silently. Nothing in the
// transcript looks wrong — writes that should have been blocked just succeed.
// That blackout is invisible unless something counts the hook's heartbeats.
//
// HOW IT DETECTS A BLACKOUT (two independent counters, no wall-clock guessing):
//   * pretool.n — bumped by pretool-dispatch.mjs on EVERY run (allow AND block:
//     the signal is "the hook process ran", not "the hook blocked").
//   * stop.n    — bumped by stop-dispatch.mjs at every turn end.
// A turn that ends without pretool.n having moved is a QUIET STOP. In an agentic
// session, tool-free turns are rare and never run in long streaks, so
// `quietStops >= QUIET_STOP_THRESHOLD` consecutive turns with zero PreToolUse
// fires means the gates are dark. The counter RESETS the moment one fires, so a
// genuine talk-only stretch self-clears on the next tool call.
//
// Deliberately NOT wall-clock based: an idle session must never raise an alarm,
// and clock skew must never be able to. Counters only.
//
// `--probe` answers the follow-up question the counters cannot: it runs the
// dispatcher as a real child process over a known-blocking payload and checks
// the deny contract. Counters dark + probe OK = the RUNTIME is not calling the
// hook. Probe broken = the harness's own code regressed.
//
// Cheap by construction: one small locked JSON update per hook process, all
// best-effort — every path here fails open, a canary must never be able to
// break a tool call or trap a turn.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { withLock } from "./lib/memory-lock.mjs";
import { HOOK_LIVENESS } from "./paths.mjs";
import { merge, report, unverifiable, verdict } from "./verdict.mjs";

// Consecutive turn-ends with zero PreToolUse fires before we call it a blackout.
export const QUIET_STOP_THRESHOLD = 3;
// A long first turn is possible, so zero Stops is a suspicion, never a denial.
export const STOP_DARK_THRESHOLD = 50;

const blank = () => ({
  pretool: { n: 0, ts: null },
  stop: { n: 0, ts: null },
  quietStops: 0,
  // pretool.n as observed at the previous Stop — the delta is what makes a stop "quiet".
  seenPretoolN: 0,
});

// Read the record, degrading to a blank one on ANY problem (absent, truncated by
// a racing write, hand-mangled). A canary that throws is worse than no canary.
export function readLiveness(root = ".") {
  try {
    const raw = JSON.parse(readFileSync(join(root, HOOK_LIVENESS), "utf8"));
    const d = blank();
    return {
      pretool: {
        n: Number(raw?.pretool?.n) || 0,
        ts: raw?.pretool?.ts ?? null,
      },
      stop: { n: Number(raw?.stop?.n) || 0, ts: raw?.stop?.ts ?? null },
      quietStops: Number(raw?.quietStops) || d.quietStops,
      seenPretoolN: Number(raw?.seenPretoolN) || d.seenPretoolN,
      ...(raw?.stopDarkWarned === true && { stopDarkWarned: true }),
    };
  } catch {
    return blank();
  }
}

const stopDark = (rec) => rec.stop?.n === 0 && rec.pretool?.n >= STOP_DARK_THRESHOLD;

// Bump the counter for one hook event. Returns the new record (also on a no-op
// event, so callers can read without a second load). Never throws.
export function stampLiveness(event, { root = ".", now = Date.now() } = {}) {
  const unchanged = () => ({ ...readLiveness(root), crossed: false });
  if (event !== "PreToolUse" && event !== "Stop") return unchanged();
  // Concurrent dispatchers must not both read 49 and announce the same crossing.
  // Drop a heartbeat on contention rather than hold up a tool or write unlocked.
  try {
    const file = join(root, HOOK_LIVENESS);
    return withLock(file, () => stampLocked(file, root, event, now), {
      exclusive: true,
      waitMs: 50,
    }).value;
  } catch {
    return unchanged();
  }
}

function stampLocked(file, root, event, now) {
  const rec = readLiveness(root);
  const iso = new Date(now).toISOString();
  if (event === "PreToolUse") {
    rec.pretool.n += 1;
    rec.pretool.ts = iso;
  } else {
    rec.stop.n += 1;
    rec.stop.ts = iso;
    // Quiet stop = a whole turn ended and not one PreToolUse hook ran.
    rec.quietStops = rec.pretool.n === rec.seenPretoolN ? rec.quietStops + 1 : 0;
    rec.seenPretoolN = rec.pretool.n;
  }
  // Older records can already be past 50. Only the latch persists, never the edge.
  const crossed = !rec.stopDarkWarned && stopDark(rec);
  if (crossed) rec.stopDarkWarned = true;
  writeFileSync(file, `${JSON.stringify(rec)}\n`);
  return { ...rec, crossed };
}

// A blank record says nothing about activity. Only an independently verified
// missing registration can raise an alarm without any heartbeats.
export function livenessVerdict(
  rec,
  { threshold = QUIET_STOP_THRESHOLD, stopRequired = false, stopRegistered = false } = {},
) {
  const r = rec ?? blank();
  const quietStops = r.quietStops ?? 0;
  // A known wiring fault needs no heartbeat evidence, even on the first SessionStart.
  if (stopRequired && !stopRegistered) {
    return {
      status: "stop-unregistered",
      quietStops,
      detail:
        "Stop gates are missing their stop-dispatch.mjs registration in .claude/settings.json",
    };
  }
  if ((r.pretool?.n ?? 0) === 0 && (r.stop?.n ?? 0) === 0) {
    return { status: "unknown", quietStops: 0, detail: "no hook heartbeats recorded yet" };
  }
  if (stopRequired && stopDark(r)) {
    return {
      status: "stop-dark-suspected",
      quietStops,
      detail: `Stop is registered but has never fired after ${r.pretool.n} PreToolUse calls`,
    };
  }
  if (quietStops >= threshold) {
    return {
      status: "blackout-suspected",
      quietStops,
      detail: `${quietStops} consecutive turn-ends with zero PreToolUse hook fires (pretool.n stuck at ${r.pretool?.n ?? 0})`,
    };
  }
  return {
    status: "live",
    quietStops,
    detail: `PreToolUse fired ${r.pretool?.n ?? 0}x over ${r.stop?.n ?? 0} turn(s)`,
  };
}

// One banner line when (and only when) the gates look dark. null otherwise, so
// the SessionStart banner stays silent in the normal case.
export function livenessBanner(verdict) {
  if (verdict?.status === "stop-unregistered")
    return `[hooks] ${verdict.detail}. Check the Stop hook list to restore turn-end checks.`;
  if (verdict?.status === "stop-dark-suspected")
    return `[hooks] ${verdict.detail}. If a turn has ended, check whether the runtime runs Stop hooks.`;
  if (verdict?.status !== "blackout-suspected") return null;
  return `[hooks] PreToolUse gates may be DARK — ${verdict.detail}. If you have been using tools, every gate is failing open: verify with \`node .playdreams/scripts/hook-liveness.mjs --probe\`. (Harmless if the last few turns were conversation only; it clears on the next tool call.)`;
}

// ── active probe ──────────────────────────────────────────────────────────────
// Run pretool-dispatch.mjs for real over a payload the gates MUST block, and
// check it emits the PreToolUse JSON-deny contract on stdout with exit 0. This
// proves the harness's own code path; it cannot prove the runtime invokes it.
export function probeDispatcher({ root = ".", execPath = process.execPath } = {}) {
  const dispatcher = join(root, ".playdreams", "hooks", "pretool-dispatch.mjs");
  if (!existsSync(dispatcher)) return { ok: false, reason: `dispatcher not found: ${dispatcher}` };
  const r = spawnSync(
    execPath,
    [dispatcher],
    // A Read of .env is blocked by block-secret-reads with no state files needed.
    {
      cwd: root,
      input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: ".env" } }),
      encoding: "utf8",
    },
  );
  if (r.error) return { ok: false, reason: `spawn failed: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, reason: `expected exit 0, got ${r.status}` };
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return { ok: false, reason: `stdout is not a single JSON object: ${JSON.stringify(r.stdout)}` };
  }
  const h = parsed?.hookSpecificOutput;
  if (h?.hookEventName !== "PreToolUse" || h?.permissionDecision !== "deny") {
    return { ok: false, reason: `wrong deny shape: ${JSON.stringify(parsed)}` };
  }
  return { ok: true, reason: h.permissionDecisionReason ?? "" };
}

// THE CANARY THAT EXITED 0 ON A POSITIVELY DETECTED BLACKOUT.
//
// `blackout-suspected` means this box has recorded N consecutive turn-ends with zero PreToolUse
// fires — the canary looked, and what it saw is that every gate is down. That exited 0 unless
// `--strict` was passed, and nothing in the harness mandates passing it, so the one state this
// script exists to detect was reported in the same colour as a healthy install. It is now a FAIL by
// default; `--strict` is still accepted and is now a no-op, so an existing invocation keeps working.
//
// `unknown` is the OTHER empty state and it is deliberately NOT a failure: no heartbeats recorded
// yet is what a fresh box and a conversation-only session both look like, and the canary genuinely
// cannot tell those from a blackout. That is UNVERIFIABLE — it is not evidence the gates are live,
// which is exactly what exit 0 used to imply.
export function livenessExit(v, probe) {
  const parts = [];
  if (probe) {
    parts.push(
      probe.ok
        ? verdict({
            status: "pass",
            checked: 1,
            of: 1,
            unit: "dispatcher probe(s)",
            detail: "denies via JSON + exit 0",
          })
        : verdict({
            status: "fail",
            checked: 1,
            of: 1,
            unit: "dispatcher probe(s)",
            reason: `the dispatcher did not deny: ${probe.reason}`,
          }),
    );
  }
  if (v.status === "blackout-suspected")
    parts.push(
      verdict({
        status: "fail",
        checked: 1,
        of: 1,
        unit: "liveness signal(s)",
        reason: `PreToolUse gates are DARK — ${v.detail}`,
      }),
    );
  else if (v.status === "unknown")
    parts.push(
      unverifiable(
        `no hook heartbeat has been recorded on this box yet — ${v.detail}. A fresh install and a total blackout look identical from here; run with --probe, or use a tool and re-check.`,
        { of: 1, unit: "liveness signal(s)" },
      ),
    );
  else
    parts.push(
      verdict({ status: "pass", checked: 1, of: 1, unit: "liveness signal(s)", detail: v.detail }),
    );
  return report("hook-liveness", merge(parts, { unit: "liveness check(s)" }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = process.cwd();
  const v = livenessVerdict(readLiveness(root));
  console.log(`hook-liveness: ${v.status} — ${v.detail}`);
  const probe = process.argv.includes("--probe") ? probeDispatcher({ root }) : null;
  if (probe)
    console.log(
      `probe: ${probe.ok ? "OK — dispatcher denies via JSON + exit 0" : `FAILED — ${probe.reason}`}`,
    );
  process.exit(livenessExit(v, probe));
}
