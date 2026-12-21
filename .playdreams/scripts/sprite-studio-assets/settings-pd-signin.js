// The Keys page's PlayDreams row (PLAYDREAMS_MCP_TOKEN, beside its per-file chips): sign in to
// PlayDreams (sign-in plan §13; Keys plan 4.3). One route,
// /api/settings/pd-signin, one action per request (probe | start | poll | switch | signout); the
// host runs lib/pd-key-signin.mjs and the key itself never reaches this page. States: signed out,
// waiting (poll every 3 s), recovering an earlier sign-in's key (poll every 15 s), connected, a key
// from .env, and on a trial key the trial banner.
import { esc } from "./ss-common.js";

export const PD_SIGNIN_ROUTE = "/api/settings/pd-signin";
export const MANAGE_DEVICES_URL = "https://users.playdreams.dev/account#devices";
export const ENDED_TEXT =
  "Trial ended. Local work continues; sign in to turn PlayDreams services back on.";
const SAFE_URL = /^https:\/\/[A-Za-z0-9._~:/?#[\]@!$'()*+,;=%-]+$/;
const DAY = 86400000;
const TRIAL_DAYS = 7;
const POLL_EVERY = 3000;
const RECOVER_EVERY = 15000;
const PROVIDER = { google: "Google", github: "GitHub" };
const SOURCE = { env: "the environment", ".env": ".env", publisher: "the publisher file" };
const WHY = ["No time limit", "A higher daily quota", "Use it on all your machines", "Revoke from one place"];
const num = (v) => Number(v).toLocaleString("en-US");
const count = (v, word) => `${num(v)} ${word}${Number(v) === 1 ? "" : "s"}`;
const btn = (id, label, primary = false) =>
  `<button class="btn${primary ? " primary" : ""}" type="button" id="${id}" data-action="env_settings">${esc(label)}</button>`;
const msg = (t, cls = "") => (t ? `<p class="st-msg${cls ? ` ${cls}` : ""}">${esc(t)}</p>` : "");
export const safeUrl = (u) => (SAFE_URL.test(String(u ?? "")) ? String(u) : null);

/**
 * The banner for a trial: { level: neutral|amber|red|ended, text, share (0..1), first: days|calls }.
 * Calls run out first when callsLeft / dailyCap < daysLeft (pd-auth's own counters). Amber at 2 days
 * or 20% of calls left; red in the last 24 hours or 5%.
 */
export function trialBanner(t = {}, now = Date.now()) {
  if (t.ended) return { level: "ended", text: ENDED_TEXT, share: 0, first: "days" };
  const days = Math.max(0, Number(t.daysLeft) || 0);
  const calls = Math.max(0, Number(t.callsLeft) || 0);
  const cap = Number(t.callsCap) || calls || 1;
  const daily = Number(t.dailyCap) || cap;
  const msLeft = t.expiresAt ? Date.parse(t.expiresAt) - now : days * DAY;
  const callShare = calls / cap;
  const dayShare = Math.max(0, Math.min(1, msLeft / (TRIAL_DAYS * DAY)));
  const first = calls / daily < days ? "calls" : "days";
  const text =
    first === "calls"
      ? `You're on a free trial: ${count(calls, "call")} or ${count(days, "day")} left.`
      : `You're on a free trial: ${count(days, "day")} or ${count(calls, "call")} left.`;
  let level = "neutral";
  if (msLeft <= 2 * DAY || callShare <= 0.2) level = "amber";
  if (msLeft <= DAY || callShare <= 0.05) level = "red";
  return { level, text, share: first === "calls" ? callShare : dayShare, first };
}

/** "Ada Lovelace (Google)" or "ada (GitHub @ada)". */
export function signedInAs(v) {
  const name = v.account ?? v.login ?? "your account";
  const p = PROVIDER[v.provider] ?? (v.provider ? String(v.provider) : "");
  const at = v.provider === "github" && v.login ? ` @${v.login}` : "";
  return p ? `${name} (${p}${at})` : name;
}

function trialBlock(v, s) {
  const b = trialBanner(v.trial, s.now);
  const pct = Math.round(b.share * 100);
  const bar = b.level === "ended" ? "" : `<div class="st-trial-bar" role="progressbar" aria-label="trial left" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>`;
  return `<div class="st-trial st-trial-${b.level}" role="status"><p class="st-trial-text">${esc(b.text)}</p>${bar}<div class="st-actions">${btn("st-pd-start", "Keep my access: sign in with Google or GitHub (about 10 seconds)", true)}</div>${msg("Your work and settings stay as they are.")}${msg(v.consent, "st-consent")}</div><p class="st-msg st-why-h">Why sign in</p><ul class="st-why">${WHY.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`;
}

function connectedBlock(v, s) {
  const usage = v.usage?.dailyLimit ? ` · today ${num(v.usage.usedToday)} of ${count(v.usage.dailyLimit, "call")}` : "";
  const confirm = s.confirmOut
    ? `<div class="st-confirm" role="alert"><span>${esc(v.shared ? "Remove this machine's copy of the key? Other machines that use it keep working." : "Sign out of this device? Its key stops working.")}</span>${btn("st-pd-out-yes", "Sign out", true)}<button class="btn" type="button" id="st-pd-out-no" data-local="cancel">Cancel</button></div>`
    : "";
  return `<p class="st-pd-who">Signed in as <b>${esc(signedInAs(v))}</b></p>${msg(`Key ${v.key_id ?? "?"}${usage}`)}<div class="st-actions">${btn("st-pd-switch", "Switch account")}${btn("st-pd-out", "Sign out of this device")}<a class="btn" href="${MANAGE_DEVICES_URL}" target="_blank" rel="noopener noreferrer">Manage devices</a></div>${confirm}`;
}

function pendingBlock(v, s) {
  const url = safeUrl(v.url);
  const link = !s.tab && url ? `<div class="st-actions"><a class="btn primary" id="st-pd-open" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open sign-in page</a></div>` : "";
  const code = v.code ? `<code class="st-env-val">${esc(v.code)}</code>` : "";
  const how = v.mode === "approve" && url ? `Open ${esc(url)} on any device and enter the code ${code}.` : `Finish signing in on the PlayDreams page in your browser.${code ? ` It shows the code ${code}.` : ""}`;
  const keep = s.kind === "switch" ? msg("Your current key keeps working until the new one is installed.") : "";
  return `<p class="st-msg">${how}</p>${link}<p class="st-msg st-wait">Waiting for the sign-in to finish…</p>${keep}<div class="st-actions">${btn("st-pd-restart", "Start over")}</div>`;
}

function recoveringBlock(v) {
  const why = v.reason === "suspended" ? " PlayDreams says this account is suspended for now." : "";
  return `${msg(`Finishing your last sign-in: checking its key with PlayDreams.${why}`)}<p class="st-msg st-wait">Its key is kept until PlayDreams confirms it.</p><div class="st-actions">${btn("st-pd-restart", "Start over")}</div>`;
}

/** The block's markup. s: { view: route answer, busy, tab, kind, confirmOut, text, bad, lines, now } */
export function renderPdSignin(s, canEdit) {
  if (!canEdit) return `<p class="st-msg">Open the studio from a session to sign in here.</p>`;
  const v = s.view ?? { state: "loading" };
  let body;
  if (v.state === "loading") body = msg("Checking your PlayDreams sign-in…");
  else if (v.state === "pending") body = pendingBlock(v, s);
  else if (v.state === "recovering") body = recoveringBlock(v);
  else if (v.state === "connected") body = connectedBlock(v, s);
  else if (v.state === "trial") body = trialBlock(v, s);
  else
    body = `<div class="st-actions">${btn("st-pd-start", "Sign in to PlayDreams", true)}<button class="btn" type="button" data-local="keys-edit" data-keys-edit="1" data-key="PLAYDREAMS_MCP_TOKEN" data-file="project">Use a key I already have</button><span class="st-msg">Free with Google or GitHub</span></div>${msg(v.consent, "st-consent")}`;
  const env = v.source && v.source !== "user-file" && v.state !== "pending"
    ? msg(`Active from ${SOURCE[v.source] ?? v.source}; it overrides the key file, so signing in or out changes only the key file.`, "st-env-note")
    : "";
  const out = `${msg(s.text, s.bad ? "bad" : "")}${(s.lines ?? []).map((l) => msg(l)).join("")}`;
  const busy = s.busy ? ' aria-busy="true"' : "";
  return `<div class="st-pd"${busy}>${env}${body}${out}</div>`;
}

/** True when the rendered view shows the gh disclosure under its start button (signed out, trial). */
export const consentShown = (v) =>
  typeof v?.consent === "string" &&
  !["loading", "pending", "recovering", "connected"].includes(v?.state);

/** A start / switch / poll answer → what the screen does next. */
export function afterStep(r, { kind = "start", tab = false } = {}) {
  if (r?.state === "pending" || r?.state === "recovering") return { view: r, poll: true, tab };
  if (r?.state === "connected") return { reprobe: true, text: "Signed in.", lines: r.lines ?? [] };
  const keep = kind === "switch" ? " Your current key still works." : "";
  const why = { denied: "Sign-in was cancelled. Nothing changed.", expired: "The sign-in page timed out. Nothing changed.", missing: "" };
  const text = r?.reason in why ? why[r.reason] : `Sign-in did not finish (${r?.reason ?? "error"}).${r?.fix ? ` ${r.fix}` : ""}`;
  return { reprobe: true, text: text ? `${text}${keep}` : "", bad: !(r?.reason in why) };
}

/**
 * Wire the block into `host`; `call` is the page's authenticated fetch. → { reprobe() }: the Keys
 * page probes again after a save or delete on the PlayDreams row, so the source shown is current.
 */
export function mountPdSignin(host, call, canEdit, { win = globalThis.window } = {}) {
  if (!host) return;
  let s = { view: { state: "loading" } };
  let timer = null;
  let inflight = Promise.resolve();
  const show = () => {
    host.innerHTML = renderPdSignin({ ...s, now: Date.now() }, canEdit);
  };
  const send = (action, extra = {}) => {
    const p = inflight.then(() => call(PD_SIGNIN_ROUTE, { body: { action, ...extra }, keyed: true }));
    inflight = p.catch(() => {});
    return p;
  };
  const fail = (e) => {
    s = { ...s, busy: false, text: e?.message || "The studio did not answer.", bad: true };
    show();
  };
  const probe = async (keep = {}) => {
    try {
      const view = await send("probe");
      s = { view, silent: view.silent ?? null, ...keep };
    } catch (e) {
      return fail(e);
    }
    show();
    if (s.view.state === "pending" || s.view.state === "recovering") schedule();
  };
  const apply = (next) => {
    if (next.reprobe) return probe({ text: next.text, bad: next.bad, lines: next.lines });
    s = { ...s, busy: false, view: next.view, tab: next.tab, text: "", lines: [] };
    show();
    if (next.poll) schedule();
  };
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        apply(afterStep(await send("poll"), { kind: s.kind, tab: s.tab }));
      } catch (e) {
        fail(e);
      }
    }, s.view?.state === "recovering" ? RECOVER_EVERY : POLL_EVERY);
  }
  const begin = async (kind) => {
    clearTimeout(timer);
    // No silent method (or a switch, which never uses one): open the tab inside the click.
    const tab = kind === "switch" || !s.silent ? win?.open?.("about:blank", "_blank") : null;
    s = { ...s, kind, busy: true, text: "", confirmOut: false };
    show();
    try {
      // gh only when the disclosure was on screen under this very button.
      const r = await send(kind, kind === "start" && consentShown(s.view) ? { consentGh: true } : {});
      const url = safeUrl(r.url);
      if (tab && r.state === "pending" && url) {
        tab.opener = null;
        tab.location.replace(url);
      } else tab?.close?.();
      apply(afterStep(r, { kind, tab: Boolean(tab && r.state === "pending" && url) }));
    } catch (e) {
      tab?.close?.();
      fail(e);
    }
  };
  const signout = async () => {
    try {
      const r = await send("signout");
      const text = r.shared ? "Removed this machine's copy. Other machines that use the key keep working." : "Signed out of this device.";
      s = { view: r, silent: s.silent, text: [text, ...(r.notes ?? [])].join(" ") };
    } catch (e) {
      return fail(e);
    }
    show();
  };
  show();
  if (canEdit) probe();
  const handle = { reprobe: async () => (canEdit ? probe() : undefined) };
  host.addEventListener("click", (e) => {
    const id = e.target.id;
    if (id === "st-pd-start") begin("start");
    else if (id === "st-pd-switch") begin("switch");
    else if (id === "st-pd-restart") begin(s.kind === "switch" ? "switch" : "start");
    else if (id === "st-pd-out-yes") signout();
    else if (id === "st-pd-out" || id === "st-pd-out-no") {
      s = { ...s, confirmOut: id === "st-pd-out" };
      show();
    }
  });
  return handle;
}
