import assert from "node:assert/strict";
import { appendFileSync, fsyncSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { appendEvent, readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(join(root, "ledger"), { recursive: true });
  return root;
}

const RESERVED = {
  op: "op_1",
  t: "2026-09-09T10:11:02.100Z",
  kind: "reserved",
  usd: 1.0,
  items: ["t-003", "t-004"],
  idem: "sk_9f3c",
};

test("appendEvent writes one JSON line per event and readEvents reads them back in order", () => {
  const root = store("ss-ledger-append-");
  appendEvent(root, RESERVED);
  appendEvent(root, {
    op: "op_1",
    t: "2026-09-09T10:11:03.220Z",
    kind: "submitted",
    items: ["t-003"],
  });
  const rows = readEvents(root);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, "reserved");
  assert.equal(rows[1].kind, "submitted");
});

test("appendEvent refuses an unknown kind rather than logging garbage", () => {
  const root = store("ss-ledger-kind-");
  assert.throws(
    () => appendEvent(root, { ...RESERVED, kind: "spent" }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("readEvents survives a torn trailing line", () => {
  const root = store("ss-ledger-torn-");
  appendEvent(root, RESERVED);
  appendFileSync(paths(root).ledgerEvents, '{"op":"op_2","kind":"res');
  assert.equal(readEvents(root).length, 1);
});

test("C2: appendEvent fsyncs the durable append (the event is on disk before it returns)", () => {
  const root = store("ss-ledger-fsync-");
  let fsynced = 0;
  const row = appendEvent(root, RESERVED, {
    fsyncFn: (fd) => {
      fsynced++;
      fsyncSync(fd); // still really flush, so the assertions below read a durable file
    },
  });
  assert.equal(fsynced, 1, "the append is fsync'd exactly once before it returns");
  assert.equal(row.kind, "reserved");
  assert.equal(readEvents(root).length, 1);
});

test("C2: a torn INTERIOR line (a lost acknowledged reservation) surfaces LEDGER_CORRUPT, not a silent drop", () => {
  const root = store("ss-ledger-interior-torn-");
  // A committed reservation whose line was corrupted, with a VALID event after it: because every row
  // is fsync'd whole before the next append, an unparseable NON-final line cannot be an in-flight
  // artifact — it is a lost acknowledged event and MUST be detected, never silently dropped (which
  // would let a later settlement find "no reservation" and book a silent zero).
  writeFileSync(
    paths(root).ledgerEvents,
    '{"op":"op_1","kind":"res\n{"op":"op_1","kind":"submitted","items":["t-003"]}\n',
  );
  assert.throws(
    () => readEvents(root),
    (e) => e.code === "LEDGER_CORRUPT",
    "a lost acknowledged reservation is detectable, not silently dropped",
  );
});

test("an unresolved reservation counts against the cap forever", () => {
  const { chargedUsd, reservedUsd, unknownUsd, totalAgainstCap } = replayLedger([RESERVED]);
  assert.equal(chargedUsd, 0);
  assert.equal(reservedUsd, 1.0);
  assert.equal(unknownUsd, 0);
  assert.equal(totalAgainstCap, 1.0);
});

test("submitted-but-unresolved is UNKNOWN, not reserved, and still counts", () => {
  const r = replayLedger([RESERVED, { op: "op_1", kind: "submitted", items: ["t-003", "t-004"] }]);
  assert.equal(r.reservedUsd, 0);
  assert.equal(r.unknownUsd, 1.0);
  assert.equal(r.totalAgainstCap, 1.0);
});

test("charged and released each resolve exactly their item's share", () => {
  const r = replayLedger([
    RESERVED,
    { op: "op_1", kind: "submitted", items: ["t-003", "t-004"] },
    { op: "op_1", kind: "charged", usd: 0.5, item: "t-003" },
    {
      op: "op_1",
      kind: "released",
      usd: 0.5,
      item: "t-004",
      reason: "provider reported not-charged",
    },
  ]);
  assert.equal(r.chargedUsd, 0.5);
  assert.equal(r.reservedUsd, 0);
  assert.equal(r.unknownUsd, 0);
  assert.equal(r.totalAgainstCap, 0.5);
  assert.deepEqual(r.unresolved, []);
});

test("a charged figure larger than the reserved share is honoured, and adjusted moves the total", () => {
  const r = replayLedger([
    { op: "op_2", kind: "reserved", usd: 0.084, items: ["r-003", "r-004"] },
    { op: "op_2", kind: "submitted", items: ["r-003", "r-004"] },
    { op: "op_2", kind: "charged", usd: 0.06, item: "r-003" },
    { op: "op_2", kind: "charged", usd: 0.06, item: "r-004" },
    {
      op: "op_2",
      kind: "adjusted",
      usd: -0.01,
      item: "r-003",
      reason: "provider corrected the figure",
    },
  ]);
  assert.equal(Number(r.chargedUsd.toFixed(6)), 0.11);
  assert.equal(r.unknownUsd, 0);
});

test("an adjusted event arriving before charged/released resolves its item, so the share is not counted twice", () => {
  const r = replayLedger([
    { op: "op_3", kind: "reserved", usd: 1.0, items: ["y-001", "y-002"] },
    { op: "op_3", kind: "submitted", items: ["y-001", "y-002"] },
    { op: "op_3", kind: "adjusted", usd: 0.4, item: "y-001", reason: "provider posted early" },
  ]);
  // y-001's 0.5 share must stop counting once adjusted resolves it — only its 0.4 adjustment
  // delta and y-002's still-unresolved 0.5 share count against the cap: 0.4 + 0.5 = 0.9, never
  // 0.4 + 1.0 (which is what double-counting y-001's share on top of its adjustment gives).
  assert.equal(r.chargedUsd, 0.4);
  assert.equal(r.reservedUsd, 0);
  assert.equal(r.unknownUsd, 0.5);
  assert.equal(r.totalAgainstCap, 0.9);
  assert.deepEqual(r.unresolved, [{ op: "op_3", item: "y-002", usd: 0.5, submitted: true }]);
});

test("charged then adjusted for the same item still produces today's totals (no regression)", () => {
  const r = replayLedger([
    { op: "op_2", kind: "reserved", usd: 0.084, items: ["r-003", "r-004"] },
    { op: "op_2", kind: "submitted", items: ["r-003", "r-004"] },
    { op: "op_2", kind: "charged", usd: 0.06, item: "r-003" },
    { op: "op_2", kind: "charged", usd: 0.06, item: "r-004" },
    {
      op: "op_2",
      kind: "adjusted",
      usd: -0.01,
      item: "r-003",
      reason: "provider corrected the figure",
    },
  ]);
  assert.equal(Number(r.chargedUsd.toFixed(6)), 0.11);
  assert.equal(r.reservedUsd, 0);
  assert.equal(r.unknownUsd, 0);
  assert.deepEqual(r.unresolved, []);
});

test("readEvents --since filters by the event timestamp", () => {
  const root = store("ss-ledger-since-");
  appendEvent(root, RESERVED);
  appendEvent(root, {
    op: "op_2",
    t: "2026-09-10T00:00:01.000Z",
    kind: "reserved",
    usd: 2,
    items: ["t-005"],
  });
  assert.equal(readEvents(root, { since: "2026-09-10T00:00:00.000Z" }).length, 1);
});
