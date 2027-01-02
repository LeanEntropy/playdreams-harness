// The Generate modal's pure render layer (Task 10): the modal shows the RESERVED COST before commit
// and the read-only magenta suffix, and an in-flight row shows an INDETERMINATE bar when the
// provider reports no progress and a determinate fill when it does. The live browser interaction is
// exercised by the t10-generate scenario; these are the tooling-assertable pieces.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cancelErrorNote,
  durationsOf,
  modelFacts,
  renderGenerateModal,
  renderInflightRow,
  renderTakeRow,
  reservedFor,
} from "./sprite-studio-assets/picker-generate.js";
import { MAGENTA_PROMPT_SUFFIX } from "./video-providers/prompt-suffix.mjs";

const MODELS = [
  {
    id: "gemini-omni-1.2-flash",
    label: "Gemini Omni 1.2 Flash",
    modes: [
      { durationSec: 4, usd: 0.4 },
      { durationSec: 8, usd: 0.8 },
    ],
  },
];

test("reservedFor prices the whole batch from the model's mode table", () => {
  // The raw product (float precision and all) — the modal formats it to 2 dp for display.
  assert.ok(
    Math.abs(reservedFor(MODELS, { model: MODELS[0].id, durationSec: 8, count: 3 }) - 2.4) < 1e-9,
  );
  assert.equal(reservedFor(MODELS, { model: MODELS[0].id, durationSec: 4, count: 1 }), 0.4);
  // An unpriced tuple is null, never a fabricated zero.
  assert.equal(reservedFor(MODELS, { model: MODELS[0].id, durationSec: 6, count: 1 }), null);
  assert.equal(reservedFor(MODELS, { model: "nope", durationSec: 8, count: 1 }), null);
});

test("switching to Wan 2.2 offers its own durations, price and framing facts", () => {
  const wanModel = {
    id: "wan-ai/wan-2-2/image-to-video",
    label: "Wan 2.2 (RunComfy)",
    nativeFps: 30,
    conditioning: ["start"],
    modes: [{ durationSec: 5, resolution: "480p", aspectRatio: "source", usd: 0.13 }],
  };
  const both = [...MODELS, wanModel];
  assert.deepEqual(durationsOf(both, MODELS[0].id), [4, 8]);
  assert.deepEqual(durationsOf(both, wanModel.id), [5]);
  assert.equal(reservedFor(both, { model: wanModel.id, durationSec: 5, count: 2 }), 0.26);
  assert.match(modelFacts(wanModel), /480p · 30 fps · aspect from the reference image/);
});

test("the modal renders the reserved cost before commit and the read-only magenta suffix", () => {
  const html = renderGenerateModal({ models: MODELS, suffix: MAGENTA_PROMPT_SUFFIX });
  // Reserved cost element, seeded with the first model's cheapest single-take price.
  assert.match(html, /id="gen-cost">\$0\.40</);
  assert.match(html, /Reserved cost/);
  // The magenta suffix is shown, marked read-only, and is NOT inside an editable control.
  assert.match(html, /class="gen-suffix"[^>]*aria-readonly="true"/);
  assert.ok(html.includes(MAGENTA_PROMPT_SUFFIX), "the exact magenta suffix text is shown");
  const suffixBlock = html.slice(html.indexOf('class="gen-suffix"'));
  assert.equal(/<textarea|<input/.test(suffixBlock.slice(0, suffixBlock.indexOf("</p>"))), false);
});

test("an in-flight row shows an INDETERMINATE bar when progress is null, a determinate fill otherwise", () => {
  const inflight = renderInflightRow({ takeId: "t-001", jobState: "running", progress: null });
  assert.match(inflight, /class="pbar indeterminate"/);
  assert.doesNotMatch(inflight, /width:/);

  const measured = renderInflightRow({ takeId: "t-002", jobState: "running", progress: 0.42 });
  assert.doesNotMatch(measured, /indeterminate/);
  assert.match(measured, /width:42%/);
});

test("a live take with a provider handle gets a Cancel affordance; a reserved one does not", () => {
  assert.match(
    renderInflightRow({ takeId: "t-001", jobState: "running", progress: null }),
    /data-cancel="t-001"/,
  );
  assert.doesNotMatch(
    renderInflightRow({ takeId: "t-002", jobState: "reserved", progress: null }),
    /data-cancel/,
  );
});

test("an overdue take is still open: its price stays counted, and Cancel shows where it is possible", () => {
  const take = {
    ...{ takeId: "t-004", jobState: "timed-out-unknown", reservedUsd: 0.5 },
    ...{ billingStatus: "unknown", canCancel: true },
  };
  const html = renderTakeRow(take);
  assert.match(html, /gt-term gt-unknown/, "theme-token unknown tone");
  assert.match(html, /takes unusually long/);
  assert.match(html, /keeps asking/);
  assert.match(html, /You may be charged for it, so \$0\.50 stays counted in your limits\./);
  assert.match(html, /data-cancel="t-004">Cancel this video</);
  const no = renderTakeRow({ ...take, canCancel: false });
  assert.doesNotMatch(no, /data-cancel=/);
  assert.match(no, /Can't be cancelled at this provider\./);
  assert.match(
    renderTakeRow({ ...take, cancelNote: "Not cancelled: <b>" }),
    /Not cancelled: &lt;b/,
  );
  assert.match(renderInflightRow({ ...take, jobState: "running", canCancel: false }), /Can't be/);
});

test("a clip that is saved but can't be opened says so, not 'downloading'", () => {
  const problem = "the video is saved, but ffprobe is not <installed>";
  const html = renderTakeRow({
    ...{ takeId: "t-004", jobState: "downloading", reservedUsd: 0.5, problem },
  });
  assert.match(html, /gt-unknown/);
  assert.match(html, /ffprobe is not &lt;installed/);
  assert.match(html, /\$0\.50 stays counted/);
  assert.doesNotMatch(html, /downloading|data-cancel=/);
});

test("a video that arrived late says which take stays chosen", () => {
  const html = renderTakeRow({ takeId: "t-001", jobState: "succeeded", keptTake: "t-002" });
  assert.match(html, /t-001 ready.*t-002 stays the chosen take/);
});

test("the `[?]` submitted-without-job-id row warns it may have been charged and will NOT resubmit", () => {
  const html = renderTakeRow({
    takeId: "t-005",
    jobState: "submitted-without-job-id",
    reservedUsd: 0.5,
    billingStatus: "unknown",
  });
  assert.match(html, /gt-unknown/);
  assert.match(html, /job id unknown/);
  assert.match(html, /NOT be resubmitted/);
  assert.match(html, /provider console/);
});

test("a provider-confirmed failure shows not-charged; a cancelled take says provider-confirmed", () => {
  const failed = renderTakeRow({
    takeId: "t-006",
    jobState: "failed",
    billingStatus: "not-charged",
    error: "SAFETY_BLOCKED",
    reservedUsd: 0,
  });
  assert.match(failed, /gt-bad/);
  assert.match(failed, /provider: SAFETY_BLOCKED/);
  assert.match(failed, /not charged \(provider-confirmed\)/);
  assert.doesNotMatch(failed, /--reconcile/, "a confirmed no-charge needs no reconcile");

  const cancelled = renderTakeRow({
    takeId: "t-007",
    jobState: "cancelled",
    billingStatus: "not-charged",
    reservedUsd: 0,
  });
  assert.match(cancelled, /cancelled/);
  assert.match(cancelled, /not charged \(provider-confirmed\)/);
});

test("a failed cancel REQUEST is surfaced on the row, not swallowed, and escaped (M3)", () => {
  const html = cancelErrorNote("t-009", "request failed (403)");
  assert.match(
    html,
    /Cancel failed: request failed \(403\)/,
    "the error is shown, not a silent no-op",
  );
  assert.match(html, /data-cancel-error="t-009"/, "keyed to the take so a retry replaces it");
  assert.match(html, /class="gt-note gt-cancel-error"/, "theme-token styled");
  // The message is HTML-escaped — a server string cannot inject markup into the row.
  assert.doesNotMatch(cancelErrorNote("t-010", "<img src=x onerror=alert(1)>"), /<img/);
});

test("a failed take whose billing is UNKNOWN says it may have been charged, not a false zero", () => {
  const html = renderTakeRow({
    takeId: "t-008",
    jobState: "failed",
    billingStatus: "unknown",
    error: "INTERNAL",
    reservedUsd: 0.5,
  });
  assert.match(
    html,
    /gt-unknown/,
    "an unconfirmed failure is the warn tone, not a clean not-charged",
  );
  assert.match(html, /may have been charged/);
  assert.match(html, /\$0\.50 stays reserved/);
});
