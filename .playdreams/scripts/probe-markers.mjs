// probe-markers — the one wire format between an in-engine probe running inside a PACKAGED build
// and the harness reading it back (plan v2 §5.1 Layer C, §6.1 Source 1).
//
// WHAT THIS CHANNEL PROVES, AND WHAT IT DOES NOT (adversarial review 2026-08-03, finding #3).
// This is ACCIDENTAL-FAILURE AND STALE-EVIDENCE DETECTION. It is NOT ADVERSARIAL ATTESTATION.
// A keyed MAC is impossible here: the verifier's secret would have to ship inside the artifact it
// verifies, where anyone holding the APK holds the key. So the format below binds a payload to a
// harness-generated RUN ID, to the identity the build reports about itself, and to the launch window
// — which catches a stale buffer, a second app printing markers, a re-used log dump, a probe from a
// different build and a truncated set. It does NOT stop a DELIBERATELY BROKEN BUILD from printing
// whatever it likes, because that build can read the run id it was handed and echo it back.
// Nothing here may be described as authentication, attestation or tamper-proofing.
//
// Why logcat and not a pulled file: a RELEASE-signed APK is not debuggable, so `adb run-as` cannot
// read its private `user://` directory, and writing to shared storage would need a runtime
// permission the shipped build must not request. `print()` from Godot lands in logcat on Android
// with no permission, no debuggability and no extra dependency.
//
// Wire format, one logcat line per chunk (logcat truncates long lines around 4 KB):
//   [PD_PROBE:<name>:<runId>:<i>/<n>] <slice of the compact JSON>
// Chunks are plain text slices of `JSON.stringify(payload)` — compact JSON contains no newline, so
// slicing is safe and needs no encoding layer. The run id rides in EVERY chunk so a set stitched
// from two different launches is detectable, not merely unlikely.
import { createHash, randomBytes } from "node:crypto";

export const CHUNK_LEN = 512;
// What a probe prints when the harness handed it no run id. It is a literal, never a wildcard: a
// read that REQUIRES a run id can never match it.
export const NO_RUN_ID = "none";
// Bump on any payload-shape change. Both sides carry it; a mismatch is a refusal, not a warning.
export const PROBE_SCHEMA_VERSION = 2;
export const RUN_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
export const MARKER_RE = /\[PD_PROBE:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):(\d+)\/(\d+)\]\s?(.*)$/;
// Every payload must carry these. `version` OR `versionCode` satisfies the version requirement.
export const REQUIRED_PAYLOAD_FIELDS = ["runId", "package", "probeSchemaVersion", "scenarioSetSha"];
// Device and host clocks are independent; the launch-window check exists to catch a payload from
// LAST WEEK's buffer, not to measure time. Anything tighter would fail honest runs.
export const DEFAULT_CLOCK_SKEW_MS = 10 * 60 * 1000;

// A fresh id per launch. Not a secret and not a challenge — a nonce that makes "this payload came
// from the launch I just started" checkable instead of assumed.
export function newRunId() {
  return randomBytes(12).toString("hex");
}

// The digest of the id list a probe ran — scenario ids for the conformance probe, sampled-monitor
// ids for the perf probe. GDScript computes the identical value with
// `"\n".join(ids).sha256_text().substr(0, 16)`, so the two sides cannot drift silently.
export function scenarioSetSha(ids) {
  const joined = (ids ?? []).map(String).join("\n");
  return createHash("sha256").update(joined, "utf8").digest("hex").slice(0, 16);
}

// Split a payload into the exact lines a probe should print. Exported so the GDScript probes and
// this parser are testable against ONE definition of the format.
export function encodeMarkerLines(name, payload, { runId = NO_RUN_ID, chunkLen = CHUNK_LEN } = {}) {
  const id = String(runId ?? NO_RUN_ID);
  if (!RUN_ID_RE.test(id)) throw new Error(`probe-markers: invalid run id ${JSON.stringify(id)}`);
  const json = JSON.stringify(payload);
  const total = Math.max(1, Math.ceil(json.length / chunkLen));
  return Array.from(
    { length: total },
    (_, i) =>
      `[PD_PROBE:${name}:${id}:${i + 1}/${total}] ${json.slice(i * chunkLen, (i + 1) * chunkLen)}`,
  );
}

// Pull every complete payload for `name` out of a logcat dump, oldest first.
//
// Robustness that matters in practice: a logcat buffer routinely holds output from a PREVIOUS
// launch of the same package, and a chunk set can be truncated by the ring buffer. So we scan
// forward, start a fresh accumulator whenever chunk 1 appears, and emit a payload only when all
// `n` chunks arrived in order, under ONE run id, and the result parses. Anything else is DROPPED,
// never half-read — a partially-read perf sample would be a fabricated measurement.
//
// This layer enforces FORMAT integrity (chunking, mixed sets, duplicate run ids, marker/payload run
// id agreement). Identity requirements — required fields, schema version, launch window — belong to
// latestMarker, which is where a caller declares how strict a read it is making.
export function decodeMarkers(logcatText, name, { runId = null } = {}) {
  const errors = [];
  const found = [];
  const seen = new Map();
  let acc = null;
  for (const rawLine of String(logcatText ?? "").split(/\r?\n/)) {
    const m = MARKER_RE.exec(rawLine);
    if (!m || m[1] !== name) continue;
    const [, , lineRun, iStr, nStr, chunk] = m;
    const i = Number(iStr);
    const n = Number(nStr);
    if (i === 1) acc = { runId: lineRun, n, next: 2, parts: [chunk] };
    else if (acc && acc.n === n && acc.next === i && acc.runId === lineRun) {
      acc.parts.push(chunk);
      acc.next = i + 1;
    } else {
      if (acc && acc.runId !== lineRun)
        errors.push(
          `${name}: dropped a MIXED chunk set — chunk ${i}/${n} carries run id "${lineRun}" while the open set carries "${acc.runId}"`,
        );
      else if (acc) errors.push(`dropped an out-of-order chunk set for ${name} at ${i}/${n}`);
      acc = null;
      continue;
    }
    if (acc.parts.length !== acc.n) continue;
    const set = acc;
    acc = null;
    let parsed;
    try {
      parsed = JSON.parse(set.parts.join(""));
    } catch (e) {
      errors.push(`${name}: complete chunk set did not parse — ${String(e?.message ?? e)}`);
      continue;
    }
    if (parsed && parsed.runId != null && String(parsed.runId) !== set.runId) {
      errors.push(
        `${name}: payload run id "${parsed.runId}" contradicts its marker run id "${set.runId}" — dropped`,
      );
      continue;
    }
    seen.set(set.runId, (seen.get(set.runId) ?? 0) + 1);
    found.push({ runId: set.runId, payload: parsed });
  }
  if (acc) errors.push(`${name}: truncated chunk set (${acc.parts.length}/${acc.n} chunks)`);
  // A run id that produced TWO complete sets is a replay or a forgery: one launch prints one
  // payload per probe. Both copies are dropped — picking either would be picking at random.
  const dupes = new Set([...seen].filter(([, c]) => c > 1).map(([id]) => id));
  for (const id of dupes)
    errors.push(
      `${name}: run id "${id}" appears in ${seen.get(id)} complete chunk sets — every copy dropped (one launch prints one payload)`,
    );
  const live = found.filter((f) => !dupes.has(f.runId));
  const mine = live.filter((f) => runId == null || f.runId === String(runId));
  // Say WHY a complete, well-formed set was not used: "no payload at all" and "payloads, none from
  // the launch I started" are different diagnoses and the caller has to be able to tell them apart.
  for (const other of new Set(live.filter((f) => !mine.includes(f)).map((f) => f.runId)))
    errors.push(
      `${name}: ignored a complete chunk set carrying run id "${other}" — this read is bound to "${runId}"`,
    );
  return { payloads: mine.map((f) => f.payload), errors };
}

// Every reason a payload is not acceptable evidence for this read. Empty array = acceptable.
function payloadProblems(payload, { runId, requireIdentity, window, expect }) {
  const bad = [];
  if (!payload || typeof payload !== "object") return ["payload is not an object"];
  if (runId != null && String(payload.runId ?? "") !== String(runId))
    bad.push(`payload run id "${payload.runId ?? "(absent)"}" is not the expected "${runId}"`);
  if (requireIdentity) {
    for (const f of REQUIRED_PAYLOAD_FIELDS)
      if (payload[f] === undefined || payload[f] === null || payload[f] === "")
        bad.push(`payload is missing the required field "${f}"`);
    const version = payload.version ?? payload.versionCode;
    if (version === undefined || version === null || version === "")
      bad.push('payload declares neither "version" nor "versionCode"');
    if (payload.probeSchemaVersion !== PROBE_SCHEMA_VERSION)
      bad.push(
        `payload probeSchemaVersion ${payload.probeSchemaVersion} != the harness's ${PROBE_SCHEMA_VERSION}`,
      );
  }
  if (window) {
    const { startMs, endMs, skewMs = DEFAULT_CLOCK_SKEW_MS } = window;
    const at = Number(payload.launchedAtMs);
    if (!Number.isFinite(at))
      bad.push("payload carries no launchedAtMs to place inside the window");
    else if (at < startMs - skewMs || at > endMs + skewMs)
      bad.push(
        `payload launchedAtMs ${at} falls outside the launch window ${startMs}..${endMs} (+/-${skewMs}ms clock skew)`,
      );
  }
  for (const [k, v] of Object.entries(expect ?? {}))
    if (payload[k] !== v)
      bad.push(`payload ${k} is ${JSON.stringify(payload[k])}, expected ${JSON.stringify(v)}`);
  return bad;
}

// The one a caller usually wants: the LAST acceptable payload. Returns { ok:false } with a reason
// rather than an empty object when nothing qualified — an absent measurement must never read as a
// measured zero, and a read that REQUIRES a run id never falls back to "the last thing in the log".
export function latestMarker(
  logcatText,
  name,
  { runId = null, requireRunId = false, requireIdentity = null, window = null, expect = null } = {},
) {
  if (requireRunId && !runId)
    return {
      ok: false,
      count: 0,
      errors: [],
      reason: `${name}: this read REQUIRES a run id and none was supplied — refusing to accept an unbound payload`,
    };
  const { payloads, errors } = decodeMarkers(logcatText, name, { runId });
  const strict = requireIdentity == null ? requireRunId : requireIdentity;
  const rejected = [];
  const kept = payloads.filter((p) => {
    const bad = payloadProblems(p, { runId, requireIdentity: strict, window, expect });
    for (const b of bad) rejected.push(`${name}: ${b}`);
    return bad.length === 0;
  });
  const all = [...errors, ...rejected];
  if (!kept.length)
    return {
      ok: false,
      count: 0,
      reason: all.length ? all[all.length - 1] : `no complete ${name} payload in the log`,
      errors: all,
    };
  return { ok: true, payload: kept[kept.length - 1], count: kept.length, errors: all };
}
