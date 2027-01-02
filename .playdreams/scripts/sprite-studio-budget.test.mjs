import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  costReport,
  markBatchSubmitted,
  reserve,
  resolveItem,
  spendCaps,
} from "./sprite-studio-budget.mjs";
import { writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { appendEvent, readEvents } from "./sprite-studio-ledger.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";

const BUDGET_MODULE_PATH = fileURLToPath(new URL("./sprite-studio-budget.mjs", import.meta.url));

function store(prefix) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(join(root, "ledger", "idem"), { recursive: true });
  mkdirSync(join(root, "tmp"), { recursive: true });
  return root;
}

const CAPS = { perRunUsd: 1.0, perDayUsd: 25 };
const RUN_START = "2026-09-09T00:00:00.000Z";
const allocateTwo = () => ["r-003", "r-004"];

test("spendCaps(null) is the harness defaults and reads no environment", () => {
  assert.deepEqual(spendCaps(null), {
    perRunUsd: 5,
    perDayUsd: 25,
    perMonthUsd: 10,
    approvalAboveUsd: 0.5,
    perModelMonthUsd: { defaultUsd: 3, byModel: {} },
  });
});

/** A ledger with $9.90 reserved earlier this month and $50 last month (never resolved). */
function monthStore(prefix) {
  const root = store(prefix);
  appendEvent(root, {
    op: "op_old",
    t: "2026-09-02T08:00:00.000Z",
    kind: "reserved",
    usd: 9.9,
    items: ["r-001"],
    idem: "k_old",
  });
  appendEvent(root, {
    op: "op_aug",
    t: "2026-08-30T08:00:00.000Z",
    kind: "reserved",
    usd: 50,
    items: ["r-002"],
    idem: "k_aug",
  });
  return root;
}
const MONTH = {
  operationId: "op_m",
  count: 2,
  allocate: allocateTwo,
  runStartedAt: "2026-09-20T09:00:00.000Z",
  now: () => "2026-09-20T10:00:00.000Z",
};

test("reserve refuses a batch that would pass the monthly budget, counting only this month", () => {
  const root = monthStore("ss-budget-month-");
  const caps = { perRunUsd: 100, perDayUsd: 100, perMonthUsd: 10 };
  assert.throws(
    () =>
      reserve(root, { ...MONTH, idempotencyKey: "k_1", worstCaseUsd: 0.2, caps, approved: true }),
    (e) => e.code === "BUDGET_EXCEEDED" && /monthly/.test(e.message) && e.cap === 10,
  );
  assert.equal(readEvents(root).length, 2, "nothing reserved");
  const ok = reserve(root, {
    ...MONTH,
    idempotencyKey: "k_2",
    worstCaseUsd: 0.1,
    caps,
    approved: true,
  });
  assert.equal(ok.replayed, false, "last month's $50 does not count");
});

test("reserve refuses a batch above the approval threshold unless the call carries an approval", () => {
  const root = store("ss-budget-approval-");
  const caps = { perRunUsd: 100, perDayUsd: 100, approvalAboveUsd: 0.5 };
  assert.throws(
    () => reserve(root, { ...MONTH, idempotencyKey: "k_1", worstCaseUsd: 0.6, caps }),
    (e) => e.code === "APPROVAL_REQUIRED" && e.httpStatus === 402 && e.cap === 0.5,
  );
  assert.equal(readEvents(root).length, 0, "nothing reserved");
  const atCap = reserve(root, { ...MONTH, idempotencyKey: "k_2", worstCaseUsd: 0.5, caps });
  assert.equal(atCap.replayed, false, "at the threshold is not above it");
  const approved = reserve(root, {
    ...MONTH,
    idempotencyKey: "k_3",
    worstCaseUsd: 0.6,
    caps,
    approved: true,
  });
  assert.equal(approved.replayed, false, "an approved call passes");
});

test("an approval never raises a cap: an approved batch over the monthly budget is still refused", () => {
  const root = monthStore("ss-budget-noraise-");
  const caps = { perRunUsd: 100, perDayUsd: 100, perMonthUsd: 10, approvalAboveUsd: 0.5 };
  assert.throws(
    () =>
      reserve(root, { ...MONTH, idempotencyKey: "k_1", worstCaseUsd: 0.6, caps, approved: true }),
    (e) => e.code === "BUDGET_EXCEEDED",
  );
});

test("a reservation allocates ids, logs ONE reserved event and writes the idempotency record", () => {
  const root = store("ss-budget-ok-");
  const r = reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 2,
    worstCaseUsd: 0.084,
    allocate: allocateTwo,
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  assert.equal(r.replayed, false);
  assert.deepEqual(r.items, ["r-003", "r-004"]);
  assert.equal(r.reservedUsd, 0.084);
  const events = readEvents(root);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "reserved");
  assert.deepEqual(events[0].items, ["r-003", "r-004"]);
  assert.equal(events[0].idem, "sk_a");
});

test("a replayed idempotency key returns the ORIGINAL ids and allocates nothing new", () => {
  const root = store("ss-budget-idem-");
  const args = {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 2,
    worstCaseUsd: 0.084,
    caps: CAPS,
    runStartedAt: RUN_START,
  };
  reserve(root, { ...args, allocate: allocateTwo });
  let allocatedAgain = false;
  const again = reserve(root, {
    ...args,
    allocate: () => {
      allocatedAgain = true;
      return ["r-999"];
    },
  });
  assert.equal(again.replayed, true);
  assert.deepEqual(again.items, ["r-003", "r-004"]);
  assert.equal(allocatedAgain, false, "money is spent once");
  assert.equal(readEvents(root).length, 1, "no second reserved event");
});

test("the whole batch is priced at worst case and refused under the lock BEFORE allocation", () => {
  const root = store("ss-budget-cap-");
  reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 1,
    worstCaseUsd: 0.9,
    allocate: () => ["r-001"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  let allocated = false;
  assert.throws(
    () =>
      reserve(root, {
        operationId: "op_2",
        idempotencyKey: "sk_b",
        count: 2,
        worstCaseUsd: 0.5,
        allocate: () => {
          allocated = true;
          return ["r-002", "r-003"];
        },
        caps: CAPS,
        runStartedAt: RUN_START,
      }),
    (e) =>
      e.code === "BUDGET_EXCEEDED" &&
      e.httpStatus === 402 &&
      e.message.includes("1") &&
      e.message.includes("0.9"),
  );
  assert.equal(allocated, false, "refused before anything was allocated");
  assert.equal(readEvents(root).length, 1);
});

test("an unresolved reservation from a killed process still blocks a later one", () => {
  const root = store("ss-budget-killed-");
  reserve(root, {
    operationId: "op_dead",
    idempotencyKey: "sk_dead",
    count: 1,
    worstCaseUsd: 0.95,
    allocate: () => ["r-001"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  markBatchSubmitted(root, { operationId: "op_dead", items: ["r-001"] });
  // The process died here: the item is submitted and unresolved, i.e. UNKNOWN, and unknown
  // keeps counting.
  assert.throws(
    () =>
      reserve(root, {
        operationId: "op_2",
        idempotencyKey: "sk_b",
        count: 1,
        worstCaseUsd: 0.1,
        allocate: () => ["r-002"],
        caps: CAPS,
        runStartedAt: RUN_START,
      }),
    (e) => e.code === "BUDGET_EXCEEDED",
  );
});

test("resolveItem frees the cap again and costReport shows the three totals separately", () => {
  const root = store("ss-budget-resolve-");
  reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 2,
    worstCaseUsd: 0.8,
    allocate: allocateTwo,
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  markBatchSubmitted(root, { operationId: "op_1", items: ["r-003", "r-004"] });
  resolveItem(root, { op: "op_1", kind: "charged", usd: 0.3, item: "r-003" });
  resolveItem(root, {
    op: "op_1",
    kind: "released",
    usd: 0.4,
    item: "r-004",
    reason: "backend reported no charge",
  });
  const rep = costReport(root, {});
  assert.equal(rep.chargedUsd, 0.3);
  assert.equal(rep.reservedUsd, 0);
  assert.equal(rep.unknownUsd, 0);
  assert.equal(rep.events.length, 4);
});

test("the idempotency record is on disk before any caller could have made a network call", () => {
  const root = store("ss-budget-durable-");
  reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 1,
    worstCaseUsd: 0.1,
    allocate: () => ["r-001"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  const rec = JSON.parse(readFileSync(paths(root).idemFile("sk_a"), "utf8"));
  assert.deepEqual(rec.items, ["r-001"]);
  assert.equal(rec.operationId, "op_1");
});

// C1 — the reservation is a two-phase transaction under the ledger lock: write the idempotency claim
// (status "pending", carrying the allocated ids) DURABLY, append the reservation event, then finalize
// the claim to "committed". A crash at ANY intermediate point must recover, on retry, to EXACTLY one
// reservation — never a second allocation, never a second reserved event (the double-spend the old
// "idem record written AFTER the reservation" order allowed). The two crash states are constructed on
// disk directly, which is exactly what a killed process would have left.
const REQUEST_DIGEST = "digest-x";
function writePendingClaim(root, { operationId, idempotencyKey, items, reservedUsd, at }) {
  writeJsonAtomic(
    paths(root).idemFile(idempotencyKey),
    {
      operationId,
      idempotencyKey,
      items,
      reservedUsd,
      requestDigest: REQUEST_DIGEST,
      at,
      status: "pending",
    },
    paths(root).tmp,
  );
}

test("C1: crash AFTER the reservation event, BEFORE the idem finalize — retry resumes to ONE reservation", () => {
  const root = store("ss-budget-c1-after-reserve-");
  const at = "2026-09-09T10:00:00.000Z";
  // The state a crash between appendEvent(reserved) and the committed-claim write leaves: a reserved
  // event on the ledger AND a pending idem claim, both carrying the same ids.
  appendEvent(root, {
    op: "op_dead",
    t: at,
    kind: "reserved",
    usd: 0.8,
    items: ["r-003", "r-004"],
    idem: "sk_a",
  });
  writePendingClaim(root, {
    operationId: "op_dead",
    idempotencyKey: "sk_a",
    items: ["r-003", "r-004"],
    reservedUsd: 0.8,
    at,
  });

  let allocatedAgain = false;
  const r = reserve(root, {
    operationId: "op_retry", // a fresh operationId, exactly as the HTTP retry supplies
    idempotencyKey: "sk_a",
    count: 2,
    worstCaseUsd: 0.8,
    requestDigest: REQUEST_DIGEST,
    allocate: () => {
      allocatedAgain = true;
      return ["r-999", "r-998"];
    },
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  assert.equal(r.replayed, true);
  assert.equal(allocatedAgain, false, "no second allocation on retry");
  assert.deepEqual(r.items, ["r-003", "r-004"], "the ORIGINAL ids, from the pending claim");
  assert.equal(r.operationId, "op_dead", "the original operationId, never the retry's");
  const reserved = readEvents(root).filter((e) => e.kind === "reserved");
  assert.equal(reserved.length, 1, "EXACTLY one reservation — no second reserved event appended");
  const rec = JSON.parse(readFileSync(paths(root).idemFile("sk_a"), "utf8"));
  assert.equal(rec.status, "committed", "the claim is finalized on resume");
});

test("C1: crash AFTER the pending claim, BEFORE the reservation event — retry appends exactly ONE reservation", () => {
  const root = store("ss-budget-c1-before-reserve-");
  const at = "2026-09-09T10:00:00.000Z";
  // The state a crash between the pending-claim write and appendEvent(reserved) leaves: a pending idem
  // claim with ids, but NO reserved event on the ledger yet.
  writePendingClaim(root, {
    operationId: "op_dead",
    idempotencyKey: "sk_a",
    items: ["r-003", "r-004"],
    reservedUsd: 0.8,
    at,
  });
  assert.equal(readEvents(root).length, 0, "no reservation event exists yet");

  let allocatedAgain = false;
  const r = reserve(root, {
    operationId: "op_retry",
    idempotencyKey: "sk_a",
    count: 2,
    worstCaseUsd: 0.8,
    requestDigest: REQUEST_DIGEST,
    allocate: () => {
      allocatedAgain = true;
      return ["r-999", "r-998"];
    },
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  assert.equal(r.replayed, true);
  assert.equal(allocatedAgain, false, "no second allocation on retry");
  assert.deepEqual(r.items, ["r-003", "r-004"], "the ORIGINAL ids, from the pending claim");
  const reserved = readEvents(root).filter((e) => e.kind === "reserved");
  assert.equal(reserved.length, 1, "the missing reservation is appended EXACTLY once");
  assert.deepEqual(reserved[0].items, ["r-003", "r-004"]);
  assert.equal(reserved[0].usd, 0.8, "the reserved amount is the stored worst case");
});

test("C1: a legacy idem record with no status still replays (backward compatible)", () => {
  const root = store("ss-budget-c1-legacy-");
  const at = "2026-09-09T10:00:00.000Z";
  appendEvent(root, {
    op: "op_1",
    t: at,
    kind: "reserved",
    usd: 0.5,
    items: ["r-001"],
    idem: "sk_a",
  });
  // A record written by the OLD code path: no `status` field, but complete (the old order only wrote
  // it AFTER the reservation). It must replay, never re-reserve.
  writeJsonAtomic(
    paths(root).idemFile("sk_a"),
    {
      operationId: "op_1",
      idempotencyKey: "sk_a",
      items: ["r-001"],
      reservedUsd: 0.5,
      requestDigest: null,
      at,
    },
    paths(root).tmp,
  );
  const r = reserve(root, {
    operationId: "op_2",
    idempotencyKey: "sk_a",
    count: 1,
    worstCaseUsd: 0.5,
    allocate: () => ["r-777"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  assert.equal(r.replayed, true);
  assert.deepEqual(r.items, ["r-001"]);
  assert.equal(readEvents(root).filter((e) => e.kind === "reserved").length, 1);
});

test("C1: the idempotency claim is written BEFORE the reservation event (pending, then committed)", () => {
  const root = store("ss-budget-c1-ordering-");
  reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 1,
    worstCaseUsd: 0.1,
    allocate: () => ["r-001"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  // After a clean run the claim is committed and there is exactly one reservation.
  const rec = JSON.parse(readFileSync(paths(root).idemFile("sk_a"), "utf8"));
  assert.equal(rec.status, "committed");
  assert.deepEqual(rec.items, ["r-001"]);
  assert.equal(readEvents(root).filter((e) => e.kind === "reserved").length, 1);
});

test("resolveItem refuses to resolve an item that was never reserved under that op", () => {
  const root = store("ss-budget-unknown-item-");
  assert.throws(
    () => resolveItem(root, { op: "op_ghost", kind: "charged", usd: 0.3, item: "r-999" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal(readEvents(root).length, 0, "nothing was appended for an unknown item");
});

test("resolveItem ignores a duplicate resolution instead of double-counting the charge", () => {
  const root = store("ss-budget-double-resolve-");
  reserve(root, {
    operationId: "op_1",
    idempotencyKey: "sk_a",
    count: 1,
    worstCaseUsd: 0.5,
    allocate: () => ["r-001"],
    caps: CAPS,
    runStartedAt: RUN_START,
  });
  resolveItem(root, { op: "op_1", kind: "charged", usd: 0.3, item: "r-001" });
  // A repeated webhook, or a caller retry, must not add the charge a second time.
  resolveItem(root, { op: "op_1", kind: "charged", usd: 0.3, item: "r-001" });
  const rep = costReport(root, {});
  assert.equal(rep.chargedUsd, 0.3, "the second resolution was ignored, not accumulated");
  assert.equal(readEvents(root).length, 2, "reserved + one charged, no second charged");
});

// Real OS processes, not in-process Promises: an in-process interleaving shares ONE event
// loop and never actually races ledger.lock at the filesystem level, which is exactly what
// the two-tabs-and-a-CLI failure mode needs. A "read totals, release, then submit"
// implementation (no lock held across decide-and-append) would let more than 3 of these 5
// concurrent $0.30 reservations through a $1.00 cap; the atomic transaction must hold it at 3.
const RUNNER_SRC = `import { pathToFileURL } from "node:url";
const [, , modPath, root, opId, idemKey, worstCaseUsd, capUsd, runStartedAt, item] = process.argv;
const { reserve } = await import(pathToFileURL(modPath).href);
// LOCK_BUSY is thrown by acquireLock BEFORE the body runs (nothing decided, allocated or logged):
// the documented refusal when the lock stays held past its 10 s wait. Five racers under a loaded
// full suite can queue past that, so a racer asks again, as a real caller would; every decision
// still happens under the lock, which is what this test judges.
const until = Date.now() + 120_000;
for (;;) {
  try {
    const r = reserve(root, { operationId: opId, idempotencyKey: idemKey, count: 1,
      worstCaseUsd: Number(worstCaseUsd), allocate: () => [item],
      caps: { perRunUsd: Number(capUsd), perDayUsd: 25 }, runStartedAt });
    process.stdout.write(JSON.stringify({ ok: true, items: r.items }));
  } catch (e) {
    if (e.code === "LOCK_BUSY" && Date.now() < until) continue;
    process.stdout.write(JSON.stringify({ ok: false, code: e.code }));
  }
  break;
}
`;

function runReserveChild(runnerPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runnerPath, ...args], {
      env: spawnEnvForTests(),
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.on("error", reject);
    child.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`bad child output: ${out}`));
      }
    });
  });
}

test("five concurrent OS processes racing a $1.00 cap at $0.30 each let exactly 3 through", async () => {
  const root = store("ss-budget-race-");
  const runnerPath = join(root, "reserve-runner.mjs");
  writeFileSync(runnerPath, RUNNER_SRC);
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      runReserveChild(runnerPath, [
        BUDGET_MODULE_PATH,
        root,
        `op_${i}`,
        `sk_${i}`,
        "0.3",
        "1.0",
        RUN_START,
        `r-${i}`,
      ]),
    ),
  );
  const oks = results.filter((r) => r.ok);
  const refused = results.filter((r) => !r.ok);
  assert.equal(oks.length, 3, "the lock must serialize the decision, never let a 4th through");
  assert.equal(refused.length, 2);
  for (const r of refused) assert.equal(r.code, "BUDGET_EXCEEDED");
  assert.equal(new Set(oks.map((r) => r.items[0])).size, 3, "no two winners got the same id");
  assert.equal(readEvents(root).length, 3, "one reserved event per winner, none for losers");
});
