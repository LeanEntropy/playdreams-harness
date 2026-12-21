import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  bannerLines,
  centralCount,
  concludeEntry,
  countLocal,
  deadlineOf,
  extendEntry,
  MAX_EXTENSIONS,
  MEASUREMENT_REGISTRY,
  MEASUREMENT_SEEN,
  measurementBanner,
  sampleVerdict,
} from "./measurement.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "measurement.mjs");
const entry = (over = {}) => ({
  id: "replay-ceiling",
  question: "Is 4000 right?",
  kind: "memory-replay",
  startedAt: "2026-09-23",
  minSamples: 50,
  concludeBy: "2026-10-23",
  decision: "Set REPLAY_CEILING",
  extensions: [],
  concluded: null,
  ...over,
});
const reg = (...m) => ({ measurements: m });

test("deadlineOf: the latest explicit extension wins over concludeBy", () => {
  assert.equal(deadlineOf(entry()), "2026-10-23");
  const e = entry({ extensions: [{ until: "2026-11-10", reason: "r", at: "2026-10-23" }] });
  assert.equal(deadlineOf(e), "2026-11-10");
});

test("bannerLines: silent while open, under minSamples and before the deadline", () => {
  assert.deepEqual(
    bannerLines(reg(entry()), { today: "2026-10-01", counts: { "replay-ceiling": 3 } }),
    [],
  );
});

test("bannerLines: CONCLUDE on the deadline day, naming the report command and the decision", () => {
  const [line] = bannerLines(reg(entry()), { today: "2026-10-23", counts: {} });
  assert.match(line, /CONCLUDE replay-ceiling/);
  assert.match(line, /measurement\.mjs report replay-ceiling/);
  assert.match(line, /Set REPLAY_CEILING/);
  assert.match(line, /extensions left: 2/);
});

test("bannerLines: early 'enough data' line when the count meets minSamples before the deadline", () => {
  const [line] = bannerLines(reg(entry()), {
    today: "2026-10-01",
    counts: { "replay-ceiling": 50 },
  });
  assert.match(line, /enough data/i);
  assert.match(line, /conclude now/i);
});

test("bannerLines: a concluded entry never nags again", () => {
  const e = entry({ concluded: { at: "2026-10-23", decision: "keep 4000" } });
  assert.deepEqual(bannerLines(reg(e), { today: "2027-01-01", counts: {} }), []);
});

test("bannerLines: an extended deadline defers the CONCLUDE line", () => {
  const e = entry({ extensions: [{ until: "2026-11-10", reason: "r", at: "2026-10-23" }] });
  assert.deepEqual(bannerLines(reg(e), { today: "2026-10-30", counts: {} }), []);
  assert.match(bannerLines(reg(e), { today: "2026-11-10", counts: {} })[0], /extensions left: 1/);
});

test("concludeEntry stamps the decision; a second conclude is refused", () => {
  const r = concludeEntry(reg(entry()), "replay-ceiling", "keep 4000", "2026-10-23");
  assert.deepEqual(r.measurements[0].concluded, { at: "2026-10-23", decision: "keep 4000" });
  assert.throws(
    () => concludeEntry(r, "replay-ceiling", "again", "2026-10-24"),
    /already concluded/,
  );
  assert.throws(
    () => concludeEntry(reg(entry()), "replay-ceiling", "", "2026-10-23"),
    /--decision/,
  );
  assert.throws(
    () => concludeEntry(reg(entry()), "nope", "x", "2026-10-23"),
    /unknown measurement/,
  );
});

test("extendEntry: explicit, later-dated, reasoned, and capped", () => {
  assert.throws(
    () => extendEntry(reg(entry()), "replay-ceiling", "2026-11-01", "", "2026-10-23"),
    /--reason/,
  );
  assert.throws(
    () => extendEntry(reg(entry()), "replay-ceiling", "2026-10-01", "r", "2026-10-23"),
    /after the current deadline/,
  );
  let r = reg(entry());
  for (let i = 0; i < MAX_EXTENSIONS; i++)
    r = extendEntry(r, "replay-ceiling", `2026-11-0${i + 1}`, "low volume", "2026-10-23");
  assert.equal(r.measurements[0].extensions.length, MAX_EXTENSIONS);
  assert.throws(() => extendEntry(r, "replay-ceiling", "2026-12-01", "again", "2026-11-02"), /cap/);
});

test("countLocal counts only the measurement's kind since startedAt", () => {
  const root = makeTempDir("measure-");
  mkdirSync(join(root, dirname(TELEMETRY_LOG)), { recursive: true });
  const rows = [
    { ts: "2026-09-22T10:00:00Z", kind: "memory-replay" }, // before start
    { ts: "2026-09-23T10:00:00Z", kind: "memory-replay" },
    { ts: "2026-09-24T10:00:00Z", kind: "memory-replay" },
    { ts: "2026-09-24T10:00:00Z", kind: "mcp" },
  ];
  writeFileSync(
    join(root, TELEMETRY_LOG),
    `${rows.map((r) => JSON.stringify(r)).join("\n")}\nnot json\n`,
  );
  assert.equal(countLocal(root, entry()), 2);
  assert.equal(countLocal(makeTempDir("measure-"), entry()), 0);
});

test("centralCount sums the /report byKind rows for the kind", () => {
  const payload = {
    byKind: [
      { kind: "memory-replay", n: 30 },
      { kind: "memory-replay", n: 5 },
      { kind: "mcp", n: 9 },
    ],
  };
  assert.equal(centralCount(payload, entry()), 35);
  assert.equal(centralCount({}, entry()), 0);
});

function registryRoot(m = entry()) {
  const root = makeTempDir("measure-");
  mkdirSync(join(root, dirname(MEASUREMENT_REGISTRY)), { recursive: true });
  writeFileSync(join(root, MEASUREMENT_REGISTRY), JSON.stringify(reg(m), null, 2));
  return root;
}

test("measurementBanner reads the registry at root; absent registry is silent", () => {
  assert.deepEqual(measurementBanner(makeTempDir("measure-"), new Date("2026-12-01")), []);
  assert.equal(measurementBanner(registryRoot(), new Date("2026-10-23T08:00:00Z")).length, 1);
});

test("measurementBanner: the last report's cached central count can fire the early line (no network)", () => {
  const root = registryRoot();
  mkdirSync(join(root, dirname(MEASUREMENT_SEEN)), { recursive: true });
  writeFileSync(
    join(root, MEASUREMENT_SEEN),
    JSON.stringify({ "replay-ceiling": { central: 61 } }),
  );
  const [line] = measurementBanner(root, new Date("2026-10-01T08:00:00Z"));
  assert.match(line, /enough data/i);
  assert.match(line, /n=61\/50/);
});

test("CLI: conclude then extend round-trip the committed registry", () => {
  const root = registryRoot();
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, ...a, "--root", root], {
      windowsHide: true,
      encoding: "utf8",
    });
  assert.equal(
    run("extend", "replay-ceiling", "--until", "2026-11-05", "--reason", "low volume").status,
    0,
  );
  assert.equal(run("conclude", "replay-ceiling", "--decision", "keep 4000").status, 0);
  const saved = JSON.parse(readFileSync(join(root, MEASUREMENT_REGISTRY), "utf8")).measurements[0];
  assert.equal(saved.extensions[0].until, "2026-11-05");
  assert.equal(saved.concluded.decision, "keep 4000");
  const again = run("conclude", "replay-ceiling", "--decision", "x");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already concluded/);
});

test("sampleVerdict: no local log and no central count is UNVERIFIABLE, never a pass", () => {
  const v = sampleVerdict(entry(), {
    local: 0,
    hasLocal: false,
    central: { n: null, why: "--local" },
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /no telemetry source/);
});

test("sampleVerdict: data present but under minSamples is UNVERIFIABLE (cannot decide yet), not '0 samples, fine'", () => {
  const zero = sampleVerdict(entry(), { local: 0, hasLocal: true, central: { n: null, why: "x" } });
  assert.equal(zero.status, "unverifiable");
  const some = sampleVerdict(entry(), { local: 12, hasLocal: true, central: { n: 20, why: "" } });
  assert.equal(some.status, "unverifiable");
  assert.equal(some.checked, 20);
  assert.equal(some.of, 50);
});

test("sampleVerdict: minSamples met (local or central) is a PASS over the minSamples denominator", () => {
  const v = sampleVerdict(entry(), { local: 0, hasLocal: false, central: { n: 61, why: "" } });
  assert.equal(v.status, "pass");
  assert.equal(v.of, 50);
  assert.equal(v.checked, 50);
  assert.match(v.detail, /n=61/);
});

test("CLI: report with no telemetry source exits UNVERIFIABLE (2), still printing the local count", () => {
  const root = registryRoot();
  const r = spawnSync(
    process.execPath,
    [CLI, "report", "replay-ceiling", "--root", root, "--local"],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(r.status, 2);
  assert.match(r.stdout, /local: 0/);
  assert.match(r.stdout, /minSamples 50: NOT met/);
  assert.match(r.stderr, /UNVERIFIABLE/);
});

test("CLI: report exits PASS (0) once the local log meets minSamples", () => {
  const root = registryRoot();
  mkdirSync(join(root, dirname(TELEMETRY_LOG)), { recursive: true });
  const rows = Array.from({ length: 50 }, () =>
    JSON.stringify({ ts: "2026-09-24T10:00:00Z", kind: "memory-replay" }),
  );
  writeFileSync(join(root, TELEMETRY_LOG), `${rows.join("\n")}\n`);
  const r = spawnSync(
    process.execPath,
    [CLI, "report", "replay-ceiling", "--root", root, "--local"],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(r.status, 0);
  assert.match(r.stdout, /minSamples 50: MET/);
  assert.match(r.stdout, /PASS/);
});

test("CLI: report on a memory-replay entry prints the drop share and the Tier-2 retrieval rule", () => {
  const root = registryRoot();
  mkdirSync(join(root, dirname(TELEMETRY_LOG)), { recursive: true });
  const rows = [
    { ts: "2026-09-24T10:00:00Z", kind: "memory-replay", dropped: 2, truncated: true },
    { ts: "2026-09-24T11:00:00Z", kind: "memory-replay", dropped: 0, truncated: false },
  ];
  writeFileSync(join(root, TELEMETRY_LOG), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  const r = spawnSync(
    process.execPath,
    [CLI, "report", "replay-ceiling", "--root", root, "--local"],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(r.status, 2, "n=2 is under minSamples — still UNVERIFIABLE");
  assert.match(
    r.stdout,
    /drop share: 1\/2 blocks dropped records \(50%\); truncated 1\/2 \[local\]/,
  );
  assert.match(r.stdout, /Tier-2 retrieval rule \(dropped>0 in >=25%\): undecided/);
});

test("CLI: a non-replay measurement prints no drop-share line", () => {
  const root = registryRoot(entry({ id: "other", kind: "mcp" }));
  const r = spawnSync(process.execPath, [CLI, "report", "other", "--root", root, "--local"], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.doesNotMatch(r.stdout, /drop share/);
});
