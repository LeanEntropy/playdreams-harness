#!/usr/bin/env node
// dev-failures — a DURABLE counter for the implementer's "3 consecutive implementation failures ->
// HALT" rule (G4b).
//
// Counted in the CONVERSATION, a restart or a compaction silently resets it to zero and the agent
// grinds forever on work it should have handed back BLOCKED. This persists the count per key (a
// feature id; the `stories` field name is historical), so the HALT survives both.
//
//   node dev-failures.mjs bump    <story-key>  [--file <p>] [--reason "<why>"] [--feature <id>]
//                                              [--signature "<first error line>"] [--check <test>]
//                                              [--runner <r>] [--class <k>] [--attempt <id>]
//   node dev-failures.mjs reset   <story-key>  [--file <p>]
//   node dev-failures.mjs count   <story-key>  [--file <p>]
//   node dev-failures.mjs retry   <feature-id> [--file <p>] [--reason "<why>"]
//   node dev-failures.mjs retries <feature-id> [--file <p>]
//
// TWO counters, because their reset rules differ (4.4):
//   - stories[key].count   — the CONSECUTIVE-failure streak; a green task resets it (`reset`).
//   - features[id].retries — the LIFETIME implementer-retry count for one feature. Nothing resets it:
//     not a green task, not a new feature start, not a review/visual fix-budget reset
//     (scope-state-fix-budget.mjs resetFixBudget — that budget lives in the ledger, this one does not).
//     `bump` also counts one retry for the same key (the key IS the feature id); `--feature <id>` names another. `retry` counts one retry
//     without touching any streak (the /execute-plan path).
//
// Every command prints JSON and exits 0 — a counter must never trap a turn.
// `halt:true` (count >= 3) is the agent's signal to stop and return BLOCKED.
// REPEAT halt: `bump --signature` stores the NORMALIZED failure signature; a second consecutive bump
// with the same normalized signature halts early (`reason:"repeat"`) — retrying an unchanged
// hypothesis against the same failure is grinding. Stored on disk, so it survives compaction too.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot, STATE_DIR } from "./paths.mjs";
import { withFileLock, writeFileAtomic } from "./sprint-status.mjs";

// Transient per-project state — lives under .playdreams/var/state/, which .gitignore already
// ignores wholesale (.gitignore:25), so the counter is never committed.
export const DEV_FAILURES = `${STATE_DIR}/dev-failures.json`;
export const HALT_AT = 3;

export const defaultFile = () => join(repoRoot(import.meta.url), DEV_FAILURES);

// A missing OR corrupt store reads as empty — a damaged counter must never block a dispatch, and
// re-counting from zero is the safe direction (it costs an extra attempt, it never wedges a story).
export function loadStore(file) {
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return s && typeof s === "object" && s.stories && typeof s.stories === "object" ? s : blank();
  } catch {
    return blank();
  }
}

const blank = () => ({ version: 1, stories: {} });

// GUARD the write target. `--file` was read once as "the file that FAILED" and an implementer
// passed the test file under repair — which mutate() then overwrote with counter JSON (recovered
// by hand). A ledger target is one of: the canonical `dev-failures.json` basename, any path under
// the gitignored var/state/ dir, a path that does not exist yet (a fresh ledger), or an existing
// file that already parses as a dev-failures ledger (`{version, stories}`). Anything else — a
// source file, an unrelated JSON — is refused so a mistyped `--file` can never destroy source.
export function isLedgerTarget(file) {
  const norm = String(file).replaceAll("\\", "/");
  if (norm === "dev-failures.json" || norm.endsWith("/dev-failures.json")) return true;
  if (norm.includes(`${STATE_DIR}/`)) return true;
  if (!existsSync(file)) return true;
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    if (s && typeof s === "object" && "version" in s && "stories" in s) return true;
  } catch {
    /* not JSON at all — definitely not a ledger */
  }
  return false;
}

const verdict = (storyKey, count) => ({ storyKey, count, halt: count >= HALT_AT, haltAt: HALT_AT });

// Advisory, like the 3-in-a-row verdict: it pauses the failing TACTIC, not all work.
export const REPEAT_HINT =
  "Same failure twice: stop retrying this tactic. Isolate the smallest failing case (a smaller " +
  "diagnostic run is fine), keep the last good build, and change the hypothesis before retrying; " +
  "the owner may override (`dev-failures.mjs reset <key>`).";

// Strip what varies between two runs of the SAME failure: absolute paths (kept as basename), line/col
// numbers, timestamps, hex ids, durations; collapse whitespace. Empty/blank input -> null.
export function normalizeSignature(text) {
  if (text == null) return null;
  let s = String(text);
  s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, "<ts>");
  s = s.replace(/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, "<ts>");
  s = s.replace(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s:"'()\\/]+[\\/])+([^\s:"'()\\/]+)/g, "$1");
  s = s.replace(/:\d+(:\d+)?\b/g, ":<n>");
  s = s.replace(/\b(line|ln|col|column)\s*\d+/gi, "$1 <n>");
  s = s.replace(/\(\d+,\s*\d+\)/g, "(<n>)");
  s = s.replace(/\b0x[0-9a-f]+\b/gi, "<hex>");
  s = s.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, "<hex>");
  s = s.replace(/\b\d+(\.\d+)?\s*(ms|s|sec|seconds|m|min|µs|us|ns)\b/g, "<dur>");
  s = s.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 500) : null;
}

// Crude failure class from the error line, used when the caller passes none.
export function classifyFailure(text) {
  const t = String(text ?? "").toLowerCase();
  if (/time[sd]? ?out/.test(t)) return "timeout";
  if (/parse error|syntax ?error|unexpected token|compile/.test(t)) return "parse";
  if (/sigsegv|segfault|crash|abort|signal \d/.test(t)) return "crash";
  if (/assert|expected/.test(t)) return "assertion";
  return "error";
}

// The repeat fingerprint: runner | check name | failure class | normalized first error line.
// Free text alone over-matches (two different tests can print the same error), so the check and
// runner are part of the identity. No error line -> null (no repeat tracking for this bump).
export function failureFingerprint({ signature, runner, check, failureClass } = {}) {
  const line = normalizeSignature(String(signature ?? "").split(/\r?\n/)[0]);
  if (!line) return null;
  const part = (v) => normalizeSignature(v) ?? "-";
  return [part(runner), part(check), failureClass || classifyFailure(line), line].join(" | ");
}
const positive = (n) => (Number.isInteger(n) && n > 0 ? n : 0);

// A stored entry flagged `repeat` keeps halting until `reset` — a fresh context reads the same HALT.
const withRepeat = (v, entry) =>
  entry?.repeat === true ? { ...v, halt: true, reason: "repeat", hint: REPEAT_HINT } : v;

// Read-only: the count for one story (0 when absent/corrupt).
export function count(storyKey, { file = defaultFile() } = {}) {
  const entry = loadStore(file).stories[storyKey];
  return withRepeat(verdict(storyKey, positive(entry?.count)), entry);
}

// Read-only: the lifetime implementer retries for one feature (0 when absent/corrupt).
export function retries(featureId, { file = defaultFile() } = {}) {
  return { featureId, retries: positive(loadStore(file).features?.[featureId]?.retries) };
}

// Locked read-modify-write, so two parallel dispatches bumping different stories cannot lose each
// other's count. Returns withFileLock's {ok, value|reason}.
function withLedger(file, fn) {
  if (!isLedgerTarget(file)) {
    throw new Error(
      `[dev-failures] refusing to write ${file}: not a dev-failures ledger. ` +
        `--file names the COUNTER file (dev-failures.json), never the story/source file that failed.`,
    );
  }
  return withFileLock(file, () => {
    const store = loadStore(file);
    const next = fn(store);
    writeFileAtomic(file, `${JSON.stringify(store, null, 2)}\n`);
    return next;
  });
}

// On lock timeout we return the LAST KNOWN count rather than throwing (fail-open).
function mutate(storyKey, file, fn) {
  const held = withLedger(file, fn);
  return held.ok ? held.value : { ...count(storyKey, { file }), lock: held.reason };
}

function countRetry(store, featureId, ts, reason) {
  if (!store.features || typeof store.features !== "object") store.features = {};
  const n = positive(store.features[featureId]?.retries) + 1;
  store.features[featureId] = {
    retries: n,
    updatedAt: ts,
    ...(reason ? { lastReason: reason } : {}),
  };
  return n;
}

// One more consecutive failure on this story (and one more lifetime retry on its feature).
// Returns the new streak count + whether to HALT.
export function bump(
  storyKey,
  {
    file = defaultFile(),
    reason = null,
    feature = storyKey,
    signature = null,
    runner = null,
    check = null,
    failureClass = null,
    attempt = null,
    now = () => new Date(),
  } = {},
) {
  return mutate(storyKey, file, (store) => {
    const prev = store.stories[storyKey];
    // A second report of the SAME attempt is a duplicate, never a new failure or a repeat.
    if (attempt && prev?.lastAttempt === String(attempt))
      return { ...withRepeat(verdict(storyKey, positive(prev.count)), prev), duplicate: true };
    const n = positive(prev?.count) + 1;
    const ts = now().toISOString();
    const sig = failureFingerprint({ signature, runner, check, failureClass });
    // Consecutive = this bump and the previous one both carried the same signature.
    const repeat = sig !== null && prev?.lastSignature === sig;
    store.stories[storyKey] = {
      count: n,
      updatedAt: ts,
      ...(reason ? { lastReason: reason } : {}),
      ...(sig ? { lastSignature: sig } : {}),
      ...(repeat ? { repeat: true } : {}),
      ...(attempt ? { lastAttempt: String(attempt) } : {}),
    };
    countRetry(store, feature, ts, reason);
    return withRepeat(verdict(storyKey, n), store.stories[storyKey]);
  });
}

// One more implementer retry on this feature; no streak is touched.
export function retry(
  featureId,
  { file = defaultFile(), reason = null, now = () => new Date() } = {},
) {
  const held = withLedger(file, (store) => ({
    featureId,
    retries: countRetry(store, featureId, now().toISOString(), reason),
  }));
  return held.ok ? held.value : { ...retries(featureId, { file }), lock: held.reason };
}

// A green task breaks the streak — the rule counts CONSECUTIVE failures. Lifetime retries stay.
export function reset(storyKey, { file = defaultFile() } = {}) {
  return mutate(storyKey, file, (store) => {
    delete store.stories[storyKey];
    return verdict(storyKey, 0);
  });
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const [cmd, key] = argv;
  const ops = { bump, reset, count, retry, retries };
  if (!ops[cmd] || !key || key.startsWith("--")) {
    console.error(
      "usage: node dev-failures.mjs <bump|reset|count|retry|retries> <key> [--file <p>] [--reason <r>] [--feature <id>] [--signature <s>] [--runner <r>] [--check <c>] [--class <k>] [--attempt <id>]",
    );
    process.exit(1);
  }
  const opts = { file: flag("file") ?? defaultFile() };
  if (cmd === "bump" || cmd === "retry") opts.reason = flag("reason");
  if (cmd === "bump" && flag("feature")) opts.feature = flag("feature");
  if (cmd === "bump") {
    const map = {
      signature: "signature",
      runner: "runner",
      check: "check",
      class: "failureClass",
      attempt: "attempt",
    };
    for (const [f, k] of Object.entries(map)) if (flag(f)) opts[k] = flag(f);
  }
  let res;
  try {
    res = ops[cmd](key, opts);
  } catch (err) {
    console.error(err.message); // a mistyped --file target must fail LOUD, never write
    process.exit(1);
  }
  console.log(JSON.stringify(res, null, 2));
  if (res.halt && res.reason === "repeat")
    console.error(
      `[X] ${key}: the same failure twice — HALT and hand back BLOCKED. ${REPEAT_HINT}`,
    );
  else if (res.halt)
    console.error(`[X] ${key}: ${res.count} consecutive failures — HALT and hand back BLOCKED.`);
  process.exit(0); // never trap a turn: the HALT is carried in the payload, not the exit code
}
