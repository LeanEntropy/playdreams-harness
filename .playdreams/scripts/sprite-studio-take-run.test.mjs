// The video-take SUBMIT / lifecycle / lease invariants (Task 9): the record location, the four
// billing numbers, submit-error handling (release ONLY on a provably pre-network refusal, else
// retain), the create-only claim that stops a crashed retry from re-POSTing, resume-without-resubmit,
// and the lease guarantees (no double-poll, heartbeat across a long advance). Every provider call is a
// stub — no live network, $0. Billing-resolution invariants live in sprite-studio-take-resolve.test.mjs;
// shared fixtures in lib/sprite-studio-take-fixtures.mjs (M9 split).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  PRICE,
  SUBMIT_OPTS,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { claimLease, readJobRecord } from "./sprite-studio-jobs.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import {
  advanceTake,
  readTakeJob,
  recoverTake,
  submitTake,
  takeLocator,
} from "./sprite-studio-take-run.mjs";

const releasedFor = (root) =>
  readEvents(root).filter((e) => e.kind === "released" && e.item === IDS.takeId);

test("the take job record lives at take.json in the take directory, not under jobs/", async () => {
  const root = store("ss-take-loc-");
  await submitted(root, stubProvider());
  const rec = readJobRecord(root, IDS.takeId, takeLocator(root, IDS));
  assert.equal(rec.jobState, "submitted");
  assert.equal(rec.providerJobId, "prov-9");
  assert.equal(rec.kind, "take");
  assert.ok(
    readFileSync(paths(root).takeRecord(...Object.values(IDS)), "utf8").includes("submitted"),
  );
});

test("the FOUR billing numbers are never collapsed — a distinct field carries each", async () => {
  const root = store("ss-take-four-");
  await submitted(root, stubProvider());
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.estimatedUsd, PRICE);
  assert.equal(rec.reservedUsd, PRICE);
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.actualUsd, null);
  for (const k of ["estimatedUsd", "reservedUsd", "billingStatus", "actualUsd"])
    assert.ok(Object.hasOwn(rec, k), `${k} is its own field`);
});

test("a 2xx-without-id (UNKNOWN_BILLING) on submit becomes submitted-without-job-id, reservation RETAINED, no resubmit", async () => {
  const root = store("ss-take-nojobid-");
  const provider = stubProvider({
    submit: () => {
      throw Object.assign(new Error("charged, no id"), {
        code: "UNKNOWN_BILLING",
        httpStatus: 200,
      });
    },
  });
  const out = await submitted(root, provider);
  assert.equal(out.jobState, "submitted-without-job-id");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "submitted-without-job-id");
  assert.equal(rec.billingStatus, "unknown");
  assert.equal(rec.reservedUsd, PRICE, "may have been charged — the reservation is retained");
  assert.equal(rec.autoRetry, false);
  const rec2 = recoverTake(root, IDS, { now: () => Date.parse(ISO()), iso: ISO });
  assert.equal(rec2.action, "manual-reconciliation");
});

test("I5: a provider-REJECTED submit (429) RETAINS — a 4xx/429 is not billing confirmation", async () => {
  const root = store("ss-take-429-");
  const provider = stubProvider({
    submit: () => {
      throw Object.assign(new Error("quota"), {
        code: "RESOURCE_EXHAUSTED",
        httpStatus: 429,
        retryable: true,
      });
    },
  });
  const out = await submitted(root, provider);
  assert.equal(
    out.jobState,
    "submitting",
    "a 429 may have reached the provider — left for recovery",
  );
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "submitting");
  assert.equal(rec.reservedUsd, PRICE, "retained — never released on a 429");
  assert.equal(releasedFor(root).length, 0);
});

test("C2: a transport rejection with NO httpStatus RETAINS — it may have billed after the POST", async () => {
  const root = store("ss-take-transport-");
  const provider = stubProvider({
    submit: () => {
      throw new Error("socket hang up"); // no code, no httpStatus, not pre-network
    },
  });
  const out = await submitted(root, provider);
  assert.equal(out.jobState, "submitting");
  const rec = readTakeJob(root, IDS);
  assert.equal(
    rec.jobState,
    "submitting",
    "a bare transport reject may have billed — retained, not released",
  );
  assert.equal(rec.reservedUsd, PRICE);
  assert.equal(releasedFor(root).length, 0, "nothing was released");
});

test("C2: a provably PRE-NETWORK refusal RELEASES — the request never reached the network", async () => {
  const root = store("ss-take-prenet-");
  const provider = stubProvider({
    submit: () => {
      throw Object.assign(new Error("no magenta suffix"), { code: "MISSING_MAGENTA_SUFFIX" });
    },
  });
  const out = await submitted(root, provider);
  assert.equal(out.ok, false);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "failed");
  assert.equal(rec.billingStatus, "not-charged");
  assert.equal(rec.reservedUsd, 0);
  assert.equal(releasedFor(root).length, 1, "a pre-network refusal releases the reservation");
});

test("a RESTART resumes polling of an in-flight take WITHOUT a second submit", async () => {
  const root = store("ss-take-resume-");
  let polls = 0;
  const provider = stubProvider({
    poll: () => {
      polls += 1;
      return polls < 2
        ? { state: "running", billing: { status: "unknown", usd: null }, error: null, raw: {} }
        : {
            state: "succeeded",
            billing: { status: "charged", usd: null },
            error: null,
            raw: { url: "u" },
          };
    },
  });
  await submitted(root, provider);
  assert.equal(provider.calls.submit.length, 1);
  await advanceTake(root, IDS, deps(provider, { owner: "crq_1" }));
  const out = await advanceTake(root, IDS, deps(provider, { owner: "crq_1" }));
  assert.equal(provider.calls.submit.length, 1, "no second submit on resume");
  assert.equal(out.jobState, "succeeded");
  assert.ok(provider.calls.poll.length >= 2, "it resumed by polling the persisted providerJobId");
  assert.equal(provider.calls.poll[0].id, "prov-9");
});

test("a crash BETWEEN submit and markSubmitted (submitting, no job id) recovers to manual, never a resubmit", async () => {
  const root = store("ss-take-crash-submit-");
  const provider = stubProvider({
    submit: () => {
      throw Object.assign(new Error("gateway"), {
        code: "HTTP_ERROR",
        httpStatus: 502,
        retryable: true,
      });
    },
  });
  await submitted(root, provider);
  let rec = readTakeJob(root, IDS);
  assert.equal(
    rec.jobState,
    "submitting",
    "a possibly-charged submit is left in submitting for recovery",
  );
  assert.equal(rec.providerJobId, null);
  assert.equal(rec.reservedUsd, PRICE, "retained — it may have been charged");
  const decision = recoverTake(root, IDS, { now: () => Date.parse(ISO()), iso: ISO });
  assert.equal(decision.action, "manual-reconciliation");
  assert.equal(decision.jobState, "submitted-without-job-id");
  rec = readTakeJob(root, IDS);
  assert.equal(rec.jobState, "submitted-without-job-id");
  assert.equal(rec.reservedUsd, PRICE);
});

test("C3: a retried submit after a crashed accepted POST does NOT re-POST or clobber the record", async () => {
  const root = store("ss-take-c3-");
  // First submit throws a 5xx AFTER the POST may have been processed: the record is left in
  // `submitting` with no job id — the manual guard. A naive retry must not erase it and resubmit.
  const provider = stubProvider({
    submit: () => {
      throw Object.assign(new Error("gateway"), { code: "HTTP_ERROR", httpStatus: 502 });
    },
  });
  await submitted(root, provider);
  assert.equal(provider.calls.submit.length, 1);
  assert.equal(readTakeJob(root, IDS).jobState, "submitting");
  const out = await submitTake(root, IDS, SUBMIT_OPTS, deps(provider));
  assert.equal(provider.calls.submit.length, 1, "no second paid POST");
  assert.equal(out.alreadyClaimed, true);
  assert.equal(out.action, "manual-reconciliation");
  const rec = readTakeJob(root, IDS);
  assert.equal(
    rec.jobState,
    "submitting",
    "the manual-guard record was not clobbered back to reserved",
  );
  assert.equal(rec.reservedUsd, PRICE, "the possibly-charged reservation is retained");
});

test("advanceTake refuses to double-poll a take another runner holds a live lease on", async () => {
  const root = store("ss-take-lease-");
  const provider = stubProvider();
  await submitted(root, provider);
  claimLease(root, IDS.takeId, {
    owner: "proc-a",
    ttlMs: 60_000,
    now: () => Date.parse(ISO()),
    locator: takeLocator(root, IDS),
  });
  const out = await advanceTake(
    root,
    IDS,
    deps(provider, { owner: "proc-b", now: () => Date.parse(ISO()) + 1_000 }),
  );
  assert.equal(out.action, "owned-elsewhere");
  assert.equal(provider.calls.poll.length, 0, "the non-owner never polled");
});

test("I6: a long advance heartbeats its lease so a second runner cannot claim it mid-flight", async () => {
  const root = store("ss-take-hb-");
  const T0 = Date.parse(ISO());
  let clock = T0;
  const now = () => clock;
  let refusedMidFlight = null;
  const provider = stubProvider({
    poll: () => {
      clock = T0 + 50_000; // the poll took ~50s of wall time (still within the initial 60s TTL)
      return {
        state: "succeeded",
        billing: { status: "charged", usd: null },
        error: null,
        raw: { url: "u" },
      };
    },
  });
  // extraction runs long: by now the clock is PAST the ORIGINAL T0+60s lease, so only a heartbeat
  // renewal keeps the lease alive. A competing runner claiming at this instant must be refused.
  const importFn = async () => {
    clock = T0 + 90_000;
    try {
      claimLease(root, IDS.takeId, {
        owner: "other-runner",
        ttlMs: 60_000,
        now,
        locator: takeLocator(root, IDS),
      });
      refusedMidFlight = false;
    } catch (e) {
      refusedMidFlight = e.code === "LEASE_HELD";
    }
    return { ok: true };
  };
  await submitted(root, provider, deps(provider, { now }));
  const out = await advanceTake(root, IDS, deps(provider, { now, importFn, owner: "crq_1" }));
  assert.equal(out.jobState, "succeeded");
  assert.equal(refusedMidFlight, true, "the heartbeat kept the lease alive past the base TTL");
});

test("finalize is idempotent — re-advancing a terminal take neither re-charges nor re-polls", async () => {
  const root = store("ss-take-idem-");
  const provider = stubProvider({
    poll: () => ({
      state: "succeeded",
      billing: { status: "charged", usd: null },
      error: null,
      raw: { url: "u" },
    }),
  });
  await submitted(root, provider);
  await advanceTake(root, IDS, deps(provider));
  const pollsAfterFirst = provider.calls.poll.length;
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  assert.equal(provider.calls.poll.length, pollsAfterFirst, "a terminal take is not polled again");
});
