import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeMarkers,
  encodeMarkerLines,
  latestMarker,
  newRunId,
  NO_RUN_ID,
  PROBE_SCHEMA_VERSION,
  scenarioSetSha,
} from "./probe-markers.mjs";

const noise = (l) => `08-03 10:00:00.000  1234  1234 I chatty  : ${l}`;
const RUN = "a1b2c3d4e5f60718293a4b5c";
const NOW = Date.UTC(2026, 7, 3, 10, 0, 0);

// A payload the strict read accepts: it carries the run id, the build's identity, the probe schema
// version and the digest of the id list the probe ran.
const good = (over = {}) => ({
  runId: RUN,
  package: "com.example.game",
  version: "1.4.0",
  versionCode: 42,
  probeSchemaVersion: PROBE_SCHEMA_VERSION,
  scenarioSetSha: scenarioSetSha(["valid_match", "scoring"]),
  launchedAtMs: NOW,
  fps: { p50: 58.2 },
  ...over,
});
const log = (payload, { runId = payload.runId ?? NO_RUN_ID, name = "perf" } = {}) =>
  encodeMarkerLines(name, payload, { runId }).map(noise).join("\n");
const strict = { runId: RUN, requireRunId: true };

// ── format round-trip (preserved behaviour) ──────────────────────────────────

test("round-trips a payload through the chunked wire format", () => {
  const payload = good({ note: "x".repeat(1500) });
  const lines = encodeMarkerLines("perf", payload, { runId: RUN });
  assert.ok(lines.length > 1, "a payload past one chunk must split");
  const got = latestMarker(lines.map(noise).join("\n"), "perf", strict);
  assert.equal(got.ok, true);
  assert.deepEqual(got.payload, payload);
});

test("the run id rides in EVERY chunk, and a single-chunk payload still declares 1/1", () => {
  const one = encodeMarkerLines("perf", { a: 1 }, { runId: RUN });
  assert.equal(one.length, 1);
  assert.match(one[0], new RegExp(`^\\[PD_PROBE:perf:${RUN}:1/1\\] `));
  const many = encodeMarkerLines("perf", { pad: "y".repeat(1200) }, { runId: RUN });
  assert.ok(many.every((l) => l.includes(`:${RUN}:`)));
});

test("only the named marker is read — a different probe's lines are ignored", () => {
  const text = [
    ...encodeMarkerLines("conformance", good({ scenarios: {} }), { runId: RUN }),
    ...encodeMarkerLines("perf", good({ fps: { p50: 60 } }), { runId: RUN }),
  ]
    .map(noise)
    .join("\n");
  assert.equal(latestMarker(text, "perf", strict).payload.fps.p50, 60);
  assert.deepEqual(latestMarker(text, "conformance", strict).payload.scenarios, {});
});

test("newRunId is a fresh, format-legal id per launch", () => {
  const a = newRunId();
  assert.notEqual(a, newRunId());
  assert.doesNotThrow(() => encodeMarkerLines("perf", { a: 1 }, { runId: a }));
});

test("encodeMarkerLines refuses a run id that would break the wire format", () => {
  assert.throws(() => encodeMarkerLines("perf", { a: 1 }, { runId: "bad:id" }), /invalid run id/);
});

test("scenarioSetSha is the digest GDScript reproduces (join on \\n, first 16 hex)", () => {
  const sha = scenarioSetSha(["valid_match", "scoring"]);
  assert.match(sha, /^[0-9a-f]{16}$/);
  assert.equal(sha, scenarioSetSha(["valid_match", "scoring"]));
  assert.notEqual(sha, scenarioSetSha(["valid_match"]), "a changed scenario set changes the sha");
});

// ── PRESERVED: partial/misordered sets are dropped, never half-read ───────────

test("a truncated chunk set is DROPPED, never half-read", () => {
  const lines = encodeMarkerLines("perf", good({ pad: "y".repeat(1200) }), { runId: RUN }).slice(
    0,
    2,
  );
  const got = latestMarker(lines.join("\n"), "perf", strict);
  assert.equal(got.ok, false, "a partial payload must not be readable as a measurement");
  assert.match(got.reason, /truncated/);
});

test("an out-of-order chunk set is dropped rather than stitched", () => {
  const [a, b, c] = encodeMarkerLines("perf", good({ pad: "z".repeat(1200) }), { runId: RUN });
  assert.equal(latestMarker([a, c, b].join("\n"), "perf", strict).ok, false);
});

test("a complete chunk set that does not parse is an error, not a payload", () => {
  const got = latestMarker(`[PD_PROBE:perf:${RUN}:1/1] {not json`, "perf", strict);
  assert.equal(got.ok, false);
  assert.match(got.reason, /did not parse/);
});

test("no marker at all is a reasoned miss, not an empty measurement", () => {
  const got = latestMarker("nothing here\nnor here", "perf", strict);
  assert.equal(got.ok, false);
  assert.equal(got.payload, undefined);
});

// ── BYPASS: an unbound payload is accepted ───────────────────────────────────

test("BYPASS BLOCKED — a forged payload carrying NO run id is refused by a strict read", () => {
  const forged = good({ runId: undefined });
  delete forged.runId;
  const got = latestMarker(log(forged, { runId: NO_RUN_ID }), "perf", strict);
  assert.equal(got.ok, false, "an unbound payload must never satisfy an artifact-bound read");
  assert.match(got.reason, /run id/);
});

test("BYPASS BLOCKED — a strict read with no run id in hand refuses instead of taking the last line", () => {
  const got = latestMarker(log(good()), "perf", { requireRunId: true });
  assert.equal(got.ok, false);
  assert.match(got.reason, /REQUIRES a run id/);
});

test("BYPASS BLOCKED — a foreign app printing a passing payload under its own run id is ignored", () => {
  const got = latestMarker(log(good({ runId: "deadbeefdeadbeef" })), "perf", strict);
  assert.equal(got.ok, false);
});

// ── BYPASS: stale evidence from an earlier launch ────────────────────────────

test("BYPASS BLOCKED — a stale payload from a PREVIOUS launch is not read as this launch's", () => {
  const text = [log(good({ runId: "0f0f0f0f0f0f0f0f", fps: { p50: 60 } })), log(good())].join("\n");
  const stale = latestMarker(text, "perf", { runId: "0f0f0f0f0f0f0f0f", requireRunId: true });
  assert.equal(stale.payload.fps.p50, 60, "each launch's payload is addressable by its run id");
  const mine = latestMarker(text, "perf", strict);
  assert.equal(mine.payload.fps.p50, 58.2);
  // …and a buffer holding ONLY the previous launch cannot satisfy this launch's read.
  const only = latestMarker(log(good({ runId: "0f0f0f0f0f0f0f0f" })), "perf", strict);
  assert.equal(only.ok, false);
});

test("BYPASS BLOCKED — a payload from outside the launch window is refused", () => {
  const opts = { ...strict, window: { startMs: NOW - 1000, endMs: NOW + 1000, skewMs: 5000 } };
  assert.equal(latestMarker(log(good()), "perf", opts).ok, true);
  const old = latestMarker(log(good({ launchedAtMs: NOW - 86_400_000 })), "perf", opts);
  assert.equal(old.ok, false);
  assert.match(old.reason, /outside the launch window/);
  const undated = good();
  delete undated.launchedAtMs;
  assert.equal(latestMarker(log(undated), "perf", opts).ok, false);
});

// ── BYPASS: replayed / stitched chunk sets ───────────────────────────────────

test("BYPASS BLOCKED — the same run id in TWO complete sets drops both (replay)", () => {
  const text = [log(good({ fps: { p50: 12 } })), log(good({ fps: { p50: 60 } }))].join("\n");
  const got = latestMarker(text, "perf", strict);
  assert.equal(got.ok, false, "a replayed run id must not resolve to whichever copy is newer");
  assert.match(got.reason, /two|2 complete chunk sets/i);
});

test("BYPASS BLOCKED — chunks from two run ids cannot be stitched into one payload", () => {
  const mine = encodeMarkerLines("perf", good({ pad: "q".repeat(1200) }), { runId: RUN });
  const theirs = encodeMarkerLines("perf", good({ pad: "r".repeat(1200) }), {
    runId: "1111222233334444",
  });
  const got = latestMarker([mine[0], theirs[1], theirs[2]].join("\n"), "perf", strict);
  assert.equal(got.ok, false);
  assert.ok(got.errors.some((e) => /MIXED chunk set/.test(e)));
});

test("BYPASS BLOCKED — a payload whose body contradicts its marker run id is dropped", () => {
  const text = encodeMarkerLines("perf", good({ runId: "9999888877776666" }), { runId: RUN }).join(
    "\n",
  );
  const got = latestMarker(text, "perf", strict);
  assert.equal(got.ok, false);
  assert.match(got.reason, /contradicts its marker run id/);
});

// ── BYPASS: a payload that does not identify the build it came from ──────────

for (const field of ["package", "scenarioSetSha", "probeSchemaVersion"]) {
  test(`BYPASS BLOCKED — a payload missing "${field}" is not evidence`, () => {
    const p = good();
    delete p[field];
    const got = latestMarker(log(p), "perf", strict);
    assert.equal(got.ok, false);
    assert.match(got.reason, new RegExp(field));
  });
}

test("BYPASS BLOCKED — a payload declaring neither version nor versionCode is refused", () => {
  const p = good();
  p.version = undefined;
  delete p.version;
  delete p.versionCode;
  const got = latestMarker(log(p), "perf", strict);
  assert.equal(got.ok, false);
  assert.match(got.reason, /version/);
});

test("BYPASS BLOCKED — a probe on a different payload schema is refused, not coerced", () => {
  const got = latestMarker(log(good({ probeSchemaVersion: 1 })), "perf", strict);
  assert.equal(got.ok, false);
  assert.match(got.reason, /probeSchemaVersion/);
});

test("BYPASS BLOCKED — a scenario set the harness did not ask for fails the expect check", () => {
  const opts = { ...strict, expect: { scenarioSetSha: scenarioSetSha(["a", "b", "c"]) } };
  const got = latestMarker(log(good()), "perf", opts);
  assert.equal(got.ok, false);
  assert.match(got.reason, /scenarioSetSha/);
});

// ── decodeMarkers' own contract ──────────────────────────────────────────────

test("decodeMarkers returns every complete payload in order, filtered by run id when asked", () => {
  const text = [log(good({ runId: "aaaabbbbccccdddd", i: 1 })), log(good({ i: 2 }))].join("\n");
  assert.deepEqual(
    decodeMarkers(text, "perf").payloads.map((p) => p.i),
    [1, 2],
  );
  assert.deepEqual(
    decodeMarkers(text, "perf", { runId: RUN }).payloads.map((p) => p.i),
    [2],
  );
});
