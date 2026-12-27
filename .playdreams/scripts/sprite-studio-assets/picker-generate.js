// The Generate modal: pick a model, prompt, duration and number of takes, see the RESERVED COST
// before committing, and watch the in-flight takes. Pricing is DERIVED from the model's own mode
// table (window.SS_VIDEO_MODELS, server-injected), never hardcoded here, so the figure shown is the
// same upper bound the server reserves. The magenta background suffix is shown greyed and read-only
// under the prompt — it is appended and non-editable (window.SS_MAGENTA_SUFFIX, server-injected).
//
// The render functions are PURE (string builders over esc) so they unit-test without a DOM; the
// wiring below runs only when openGenerate is called from a click.
import { renderFrameSlots, wireFrameSlots } from "./generate-frames.js";
import { apiFetch, esc, sessionToken, TOKEN_HEADER } from "./ss-common.js";

const usd = (n) => (typeof n === "number" && Number.isFinite(n) ? `$${n.toFixed(2)}` : "—");
const modelOf = (models, id) => (models ?? []).find((m) => m.id === id) ?? models?.[0];
// The durations the CHOSEN model offers (Omni 3 to 10 s, Wan 5 s) — rebuilt when the model changes.
export const durationsOf = (models, id) =>
  [...new Set((modelOf(models, id)?.modes ?? []).map((m) => m.durationSec))].sort((a, b) => a - b);
const durationOptions = (models, id) =>
  durationsOf(models, id).map((d) => `<option value="${d}">${d}s</option>`).join("");

// One line of model facts under the picker, from the server-injected mode table: resolution, fps,
// framing (a "source" aspect follows the start image) and which frames condition the clip.
export function modelFacts(model) {
  const mode = model?.modes?.[0];
  if (!mode) return "";
  const aspect = mode.aspectRatio === "source" ? "aspect from the reference image" : (model.modes ?? []).map((m) => m.aspectRatio).filter((a, i, all) => all.indexOf(a) === i).join(" / ");
  const fps = model.nativeFps ? ` · ${model.nativeFps} fps` : "";
  const cond = (model.conditioning ?? []).includes("start+end") ? "start (+ optional end) frame" : "starts from the reference image";
  return `${mode.resolution ?? ""}${fps} · ${aspect} · ${cond}`;
}

// The whole-batch reserved upper bound, from the model's mode table. null when the tuple is unpriced.
export function reservedFor(models, { model, durationSec, count }) {
  const m = (models ?? []).find((x) => x.id === model);
  const mode = (m?.modes ?? []).find((md) => md.durationSec === Number(durationSec));
  if (!mode || typeof mode.usd !== "number") return null;
  const n = Number(count);
  return Number.isInteger(n) && n > 0 ? mode.usd * n : null;
}

// The model the modal opens on: the server's default (Wan 2.2 on the resolved provider) when its key
// is present, else the first keyed model, else the first listed. keyPresent absent = keyed (stubs).
const keyed = (m) => m?.keyPresent !== false;
export const initialModel = (models) =>
  (models ?? []).find((m) => m.isDefault && keyed(m)) ?? (models ?? []).find(keyed) ?? models?.[0];

// A model whose provider key is missing stays listed, disabled and greyed, as "(no token)"; its title
// names the env var. The server sends presence only, never a value.
export function modelOption(m, selectedId) {
  if (!keyed(m))
    return `<option value="${esc(m.id)}" class="gen-nokey" disabled title="Set ${esc(m.keyEnv ?? "its key")} in .env to use this model">${esc(m.label ?? m.id)} (no token)</option>`;
  return `<option value="${esc(m.id)}"${m.id === selectedId ? " selected" : ""}>${esc(m.label ?? m.id)}</option>`;
}

export function renderGenerateModal({ models = [], suffix = "", frames = {} } = {}) {
  const first = initialModel(models);
  const modelOpts = models.map((m) => modelOption(m, first?.id)).join("");
  const durOpts = durationOptions(models, first?.id);
  const initial = reservedFor(models, { model: first?.id, durationSec: durationsOf(models, first?.id)[0], count: 1 });
  const none = models.length > 0 && !models.some(keyed);
  const hint = none
    ? `<p class="gen-dim gen-hint">No video provider key is set yet. Add ${esc([...new Set(models.map((m) => m.keyEnv).filter(Boolean))].join(", "))} to the project .env and reopen the studio.</p>`
    : "";
  return `<div class="gen-scrim" id="gen-scrim"><div class="gen-modal" role="dialog" aria-modal="true" aria-label="Generate takes">
  <div class="gen-head"><h2>Generate takes</h2><button class="gen-x" id="gen-close" type="button" data-local="close" aria-label="close">&times;</button></div>
  <form id="gen-form" class="gen-form">
    <label class="gen-field">Model<select id="gen-model" name="model" data-action="art_generate_take">${modelOpts}</select></label>
    <p class="gen-dim" id="gen-facts">${esc(modelFacts(first))}</p>${hint}
    ${renderFrameSlots(first, frames)}
    <label class="gen-field">Prompt<textarea id="gen-prompt" name="prompt" data-action="art_generate_take" rows="3" required placeholder="what happens in the clip"></textarea></label>
    <p class="gen-suffix" id="gen-suffix" aria-readonly="true" title="appended automatically, not editable">${esc(suffix)}</p>
    <div class="gen-grid">
      <label class="gen-field">Duration<select id="gen-duration" name="durationSec" data-action="art_generate_take">${durOpts}</select></label>
      <label class="gen-field">Takes<input id="gen-count" name="count" data-action="art_generate_take" type="number" min="1" max="4" value="1"></label>
    </div>
    <div class="gen-cost">Reserved cost <b id="gen-cost">${usd(initial)}</b> <span class="gen-dim">held before generation</span></div>
    <div class="gen-foot"><button class="btn" type="button" id="gen-cancel" data-local="cancel">Cancel</button><button class="btn primary" type="submit" id="gen-submit" data-action="art_generate_take">Generate</button></div>
    <span class="readout" id="gen-state"></span>
  </form>
  <div class="gen-inflight" id="gen-inflight"></div>
</div></div>`;
}

// A take still moving through the provider: a live job whose in-flight bar shows. `cancel-requested`
// is included so its bar keeps showing while the cancel is decided.
const PENDING = new Set(["reserved", "submitting", "submitted", "running", "downloading", "cancel-requested"]);
// Over 15 minutes and still open: the studio goes on asking, so the window does too.
const OVERDUE = "timed-out-unknown";
// An open job that has a provider handle and so can be cancelled from the row.
const CANCELLABLE = new Set(["submitted", "running", "downloading", "cancel-requested", OVERDUE]);
// Unknown-billing terminals: the take MAY have been charged and only reconcile can settle it.
const UNKNOWN_BILLING = new Set(["provider-failed-unknown", "submitted-without-job-id"]);
const TERMINAL = new Set(["succeeded", "failed", "cancelled", ...UNKNOWN_BILLING]);

// Cancel where the provider supports it (best-effort; the reply is honest about it), else why not.
function cancelPart(t) {
  if (!CANCELLABLE.has(t.jobState)) return "";
  if (t.canCancel === false)
    return `<span class="gt-note gt-nocancel">Can't be cancelled at this provider.${t.jobState === OVERDUE ? "" : " The price stays counted."}</span>`;
  const note = t.cancelNote ? `<span class="gt-note" data-cancel-note>${esc(t.cancelNote)}</span>` : "";
  return `<button class="gt-cancel" type="button" data-action="art_cancel" data-cancel="${esc(t.takeId)}">Cancel this video</button>${note}`;
}

// One in-flight take row. When the provider reports NO progress (progress == null) the bar is
// INDETERMINATE — animated, no set width; a numeric progress renders a determinate fill.
export function renderInflightRow(t) {
  const bar =
    t.progress == null
      ? `<div class="pbar indeterminate"><span></span></div>`
      : `<div class="pbar"><span style="width:${Math.max(0, Math.min(100, Math.round(Number(t.progress) * 100)))}%"></span></div>`;
  return `<div class="gen-take" data-take="${esc(t.takeId)}"><span class="gt-id">${esc(t.takeId)}</span><span class="gt-state">${esc(t.jobState ?? "")}</span>${bar}${cancelPart(t)}</div>`;
}

const keptNote = (t) =>
  t.keptTake ? `${esc(t.keptTake)} stays the chosen take. To use this one, approve it in the Sprites page.` : "";

// A terminal / unresolved take rendered HONESTLY (spec §6.4): a clean success, a provider-confirmed
// no-charge failure, or an `[?]` unknown-billing row that says the take may have been charged and
// that its reservation stays counted until reconcile settles it — never a silent "done".
export function renderTakeRow(t) {
  const s = t.jobState;
  if (t.problem && !TERMINAL.has(s)) {
    const note = `${esc(t.problem)}. The studio tries again by itself. ${usd(t.reservedUsd)} stays counted in your limits.`;
    return terminalCard(t, "unknown", "[?]", `${esc(t.takeId)} can't be opened on this computer`, note);
  }
  if (PENDING.has(s)) return renderInflightRow(t);
  if (s === "succeeded") return terminalCard(t, "ok", "[+]", `${esc(t.takeId)} ready`, keptNote(t));
  if (s === "cancelled")
    return terminalCard(t, "bad", "[X]", `${esc(t.takeId)} cancelled`, "Billing: not charged (provider-confirmed).");
  if (s === "failed") {
    const notCharged = t.billingStatus === "not-charged";
    const why = t.error ? ` — provider: ${esc(t.error)}` : "";
    const bill = notCharged
      ? "Billing: not charged (provider-confirmed)."
      : `Billing: may have been charged. ${usd(t.reservedUsd)} stays reserved until reconciled.`;
    return terminalCard(t, notCharged ? "bad" : "unknown", "[X]", `${esc(t.takeId)} failed${why}`, bill, !notCharged);
  }
  if (s === OVERDUE) {
    const note = `The studio keeps asking and collects the video when it is done. You may be charged for it, so ${usd(t.reservedUsd)} stays counted in your limits.`;
    return terminalCard(t, "unknown", "[?]", `${esc(t.takeId)} takes unusually long`, note, false, cancelPart(t));
  }
  if (UNKNOWN_BILLING.has(s)) {
    const noId = s === "submitted-without-job-id";
    const head = `${esc(t.takeId)} ${noId ? "submitted, job id unknown" : "no result — provider failed"}`;
    const note = noId
      ? "The process stopped between submitting and recording the job id. This may have been charged; it will NOT be resubmitted automatically. Check the provider console."
      : `${t.error ? `${esc(t.error)} ` : ""}The provider may still have run and billed this job. ${usd(t.reservedUsd)} stays reserved against today's cap until it is reconciled.`;
    return terminalCard(t, "unknown", "[?]", head, note, true);
  }
  return renderInflightRow(t);
}

// The inline note shown on a take's row when the cancel REQUEST itself fails (a 403/500 / network
// error — NOT a provider "cannot cancel", which comes back ok:true with providerConfirmed:false). It
// is surfaced before the Cancel button is re-enabled so a failed request is never a silent no-op.
export function cancelErrorNote(takeId, message) {
  return `<span class="gt-note gt-cancel-error" data-cancel-error="${esc(takeId)}">Cancel failed: ${esc(message)}</span>`;
}

// tone: ok | bad | unknown (theme tokens --good / --bad / --warn). `reconcile` adds the how-to line.
function terminalCard(t, tone, glyph, head, note, reconcile = false, extra = "") {
  const noteEl = note ? `<span class="gt-note">${note}</span>` : "";
  const hint = reconcile
    ? `<span class="gt-hint">Reconcile now: <code>sprite-studio-generate.mjs --reconcile</code></span>`
    : "";
  return `<div class="gen-take gt-term gt-${tone}" data-take="${esc(t.takeId)}"><span class="gt-glyph">${glyph}</span><div class="gt-col"><span class="gt-head">${head}</span>${noteEl}${hint}${extra}</div></div>`;
}

// Wiring — browser only. Reads the server-injected model table + suffix, opens the modal over the
// page, keeps the reserved cost live, POSTs generate with a fresh Idempotency-Key, then polls GET
// job for each take until terminal. `defaults` is { characterId, actionId, frames?: { start, end } }.
export function openGenerate(defaults = {}) {
  const models = Array.isArray(globalThis.SS_VIDEO_MODELS) ? globalThis.SS_VIDEO_MODELS : [];
  const suffix = typeof globalThis.SS_MAGENTA_SUFFIX === "string" ? globalThis.SS_MAGENTA_SUFFIX : "";
  const host = document.createElement("div");
  host.innerHTML = renderGenerateModal({ models, suffix, frames: defaults.frames });
  const scrim = host.firstElementChild;
  document.body.appendChild(scrim);
  const $ = (id) => scrim.querySelector(`#${id}`);
  const close = () => scrim.remove();
  // Start/end frames: the end slot follows the selected model's conditioning (start+end only).
  const slots = wireFrameSlots(scrim, {
    modelOf: () => modelOf(models, $("gen-model").value),
    characterId: () => defaults.characterId,
    initial: defaults.frames,
  });
  const recost = () => {
    $("gen-cost").textContent = usd(
      reservedFor(models, { model: $("gen-model").value, durationSec: $("gen-duration").value, count: $("gen-count").value }),
    );
  };
  // A model change re-offers ITS durations and facts (Wan is 5 s only), then re-prices.
  $("gen-model").addEventListener("input", () => {
    const id = $("gen-model").value;
    $("gen-duration").innerHTML = durationOptions(models, id);
    $("gen-facts").textContent = modelFacts(modelOf(models, id));
    slots.refresh();
  });
  for (const id of ["gen-model", "gen-duration", "gen-count"]) $(id).addEventListener("input", recost);
  $("gen-close").addEventListener("click", close);
  $("gen-cancel").addEventListener("click", close);
  scrim.addEventListener("click", (e) => {
    if (e.target === scrim) close();
  });
  $("gen-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const state = $("gen-state");
    $("gen-submit").disabled = true;
    try {
      const body = {
        characterId: defaults.characterId,
        actionId: defaults.actionId,
        prompt: $("gen-prompt").value,
        model: $("gen-model").value,
        durationSec: Number($("gen-duration").value),
        count: Number($("gen-count").value),
        ...slots.fields(),
      };
      const res = await fetch("/api/art-studio/generate", {
        method: "POST",
        headers: {
          [TOKEN_HEADER]: sessionToken(),
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
          // The artist's own Generate click: the page key is its own approval (no card).
          ...(globalThis.SS_PAGE?.pageKey ? { "x-pd-page-key": globalThis.SS_PAGE.pageKey } : {}),
        },
        body: JSON.stringify(body),
      });
      const out = await res.json();
      if (!out.ok) {
        state.textContent = `${out.code}: ${out.error ?? ""}`;
        $("gen-submit").disabled = false;
        return;
      }
      state.textContent = `reserved ${usd(out.reservedUsd)} · ${out.submittedTakeIds.length} submitted`;
      await pollTakes(defaults, out.results ?? [], $("gen-inflight"));
    } catch (err) {
      state.textContent = err.message;
      $("gen-submit").disabled = false;
    }
  });
  recost();
  return scrim;
}

const FAST_ROUNDS = 600; // 20 minutes at 2 s, then every 10 s
async function pollTakes({ characterId, actionId }, initial, container) {
  const rows = new Map(initial.map((r) => [r.takeId, r]));
  const draw = () => {
    container.innerHTML = [...rows.values()].map(renderTakeRow).join("");
  };
  const refresh = async (takeId) => {
    const rec = await apiFetch(`job/${characterId}/${actionId}/${takeId}`);
    rows.set(takeId, { ...rec, cancelNote: rows.get(takeId)?.cancelNote });
  };
  // Best-effort cancel from a live row. The reply is honest: on a confirmed cancel the row flips to
  // `cancelled`; otherwise it stays open with its reservation retained, and the row says why.
  container.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-cancel]");
    if (!btn) return;
    const takeId = btn.getAttribute("data-cancel");
    btn.disabled = true;
    let cancelNote;
    try {
      const out = await apiFetch(`job/${characterId}/${actionId}/${takeId}/cancel`, { method: "POST", body: {}, keyed: true });
      if (!out.providerConfirmed) cancelNote = `Not cancelled: ${out.reason ?? "the provider did not confirm it"}`;
      rows.set(takeId, { ...rows.get(takeId), cancelNote });
      await refresh(takeId);
      draw();
    } catch (err) {
      // A 403/500/network failure is NOT a no-op — say so on the row before re-enabling the button,
      // so the operator sees the cancel did not go through and can retry.
      const row = btn.closest?.("[data-take]") ?? container;
      row.querySelector?.("[data-cancel-error]")?.remove();
      row.insertAdjacentHTML("beforeend", cancelErrorNote(takeId, err?.message ?? "request failed"));
      btn.disabled = false;
    }
  });
  draw();
  // As long as the window is open: a video can take hours, and a lost request is only tried again.
  const open = () => [...rows.values()].filter((r) => !TERMINAL.has(r.jobState));
  for (let round = 0; open().length; round++) {
    await new Promise((r) => setTimeout(r, round < FAST_ROUNDS ? 2000 : 10_000));
    if (!container.isConnected) return;
    const before = JSON.stringify([...rows.values()]);
    for (const { takeId } of open()) await refresh(takeId).catch(() => {});
    if (JSON.stringify([...rows.values()]) !== before) draw(); // else a message on a row stays
  }
}
