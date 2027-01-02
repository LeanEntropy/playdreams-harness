// Settings page entry: the spend limits (costLedger in .playdreams/config.json), where each value
// comes from, spend so far, pending budget requests and the budget history. Reads need the link token
// only, whatever host generation the tab last saw; Save, Approve, Decline and Delete need the page key (this
// page opened through studio_open), the same bar as an approval card. Agents cannot raise a limit
// (budget-guard): they file a request that waits here and in the chat. The markup is settings-view.js;
// every failure renders as its readable panel with Retry.
import { mountFoldersSection } from "./settings-folders.js";
import { mountOwnerSection } from "./settings-owner.js";
import { mountScreenshotsSection } from "./settings-screenshots.js";
import { mountVideoSection } from "./settings-video.js";
import { mountViewerSection } from "./settings-viewer.js";
import { describeFailure, failurePanel, READ_ONLY_NOTE, renderSettings } from "./settings-view.js";
import { esc, pageHead, ready, session, sessionToken, TOKEN_HEADER } from "./ss-common.js";
import "./studio-chat.js";

const ROUTE = "/api/settings/budget";
// Keys moved to their own page: old #keys / #env-KEY links (bookmarks, docs, old command copies)
// land there with the same anchor.
const oldKeys = /^#(keys|env-[A-Za-z_][A-Za-z0-9_]{0,63})$/.exec(location.hash);
if (oldKeys)
  ready().then((r) => {
    // Only once the sign-in is kept: leaving earlier would lose it, or the reason why it failed.
    if (r?.ok && !r.warning) location.replace(`/art-studio/keys${oldKeys[1] === "keys" ? "" : location.hash}`);
  });
const root = document.getElementById("ss-root");
// A page key the host refused (this tab outlived the host that issued it) is dropped: the page then
// shows its controls read-only.
let keyRefused = false;
const pageKey = () => (keyRefused ? null : (globalThis.SS_PAGE?.pageKey ?? null));

async function call(path, { body, keyed } = {}) {
  await session();
  const headers = { [TOKEN_HEADER]: sessionToken() };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (keyed) headers["x-pd-page-key"] = pageKey() ?? "";
  // A keyed write also names this tab's host generation: the card decision route checks it.
  const gen = globalThis.SS_PAGE?.generation || globalThis.sessionStorage?.getItem("ssGen");
  if (keyed && gen) headers["x-pd-generation"] = String(gen);
  let r;
  try {
    // The budget route answers with as many history lines as the page shows.
    r = await fetch(path === ROUTE ? `${ROUTE}?history=${historyShown}` : path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
    });
  } catch {
    throw Object.assign(new Error("the studio did not answer"), { code: "UNREACHABLE" });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) {
    const e = Object.assign(new Error(j.error ?? `request failed (${r.status})`), { code: j.code, keys: j.keys });
    if (e.code === "BAD_PAGE_KEY") {
      keyRefused = true;
      globalThis.SS_DROP_PAGE_KEY?.();
    }
    throw e;
  }
  return j;
}

// The terminal confirm code: asked from the host with the page key, held only in the DOM node below
// (data-pd-secret: every capture blanks it), never in page state, and cleared when it expires.
async function showCode(btn, id) {
  const slot = [...document.querySelectorAll("[data-code-for]")].find((n) => n.dataset.codeFor === id);
  if (!slot) return;
  btn.disabled = true;
  try {
    const j = await call(ROUTE, { body: { terminalCode: id }, keyed: true });
    slot.textContent = `In your own terminal: node .playdreams/scripts/budget.mjs apply --request ${id}, then type ${j.code}. Valid ${j.validMinutes} minutes, once.`;
    setTimeout(() => (slot.textContent = ""), j.validMinutes * 60_000);
  } catch (err) {
    writeFailed(err, "load");
  } finally {
    btn.disabled = false;
  }
}

let shown = null; // the state on screen: its raw config values are the save's CAS snapshot
function render(s) {
  shown = s;
  const canEdit = Boolean(pageKey());
  root.innerHTML = renderSettings(s, canEdit);
  mountOwnerSection(document.getElementById("st-owner"), call, canEdit);
  mountVideoSection(document.getElementById("st-video"), call, canEdit);
  mountViewerSection(document.getElementById("st-viewer"));
  mountFoldersSection(document.getElementById("st-folders"), call, canEdit);
  mountScreenshotsSection(document.getElementById("st-screenshots"), call, canEdit);
}

const say = (text, bad = false) => {
  const m = document.getElementById("st-msg");
  if (m) {
    m.textContent = text;
    m.classList.toggle("bad", bad);
  }
};

/** A write the host refused: a refused key re-renders read-only; anything else is the panel. */
function writeFailed(e, retry) {
  if (e.code === "BAD_PAGE_KEY" && shown) {
    render(shown);
    return say(`${describeFailure(e).what} ${READ_ONLY_NOTE}`, true);
  }
  const host = document.getElementById("st-confirm-host");
  if (host) host.innerHTML = failurePanel(e, retry);
}

function readForm() {
  const changes = {};
  // A row the owner's .env sets (data-env) is read-only here: never sent.
  for (const tr of root.querySelectorAll("tr[data-key]:not([data-env])")) {
    const off = tr.querySelector(".st-off-box")?.checked;
    const v = tr.querySelector('input[type="number"]').value.trim();
    if (off) changes[tr.dataset.key] = null;
    else if (v !== "") changes[tr.dataset.key] = Number(v);
  }
  for (const tr of root.querySelectorAll("tr[data-model-key]:not([data-env])")) {
    const v = tr.querySelector('input[type="number"]').value.trim();
    if (v !== "" && Number(v) !== Number(tr.dataset.was)) changes[tr.dataset.modelKey] = Number(v);
  }
  return changes;
}

// How many history lines to show; "Show more" adds a page (the host caps it at 500).
let historyShown = 20;
async function load() {
  try {
    render(await call(ROUTE));
  } catch (e) {
    root.innerHTML = `${pageHead("Settings")}${failurePanel(e, "load")}`;
  }
}

async function save(confirm = false) {
  try {
    const rows = [...(shown?.limits ?? []), ...(shown?.modelBudgets ?? [])];
    const expect = Object.fromEntries(rows.map((l) => [l.key, l.config]));
    render(await call(ROUTE, { body: { changes: readForm(), confirm, expect }, keyed: true }));
    say("Saved.");
  } catch (e) {
    if (e.code === "STALE") {
      await load();
      return say("A limit changed meanwhile (an approved request?): the page is reloaded, check and save again.", true);
    }
    if (e.code !== "CONFIRM_REQUIRED") return writeFailed(e, "save");
    document.getElementById("st-confirm-host").innerHTML =
      `<div class="st-confirm" role="alert"><span>This is a big raise of ${esc((e.keys ?? []).join(", "))} (off, more than double, or over $100 more). Save it anyway?</span><button class="btn primary" type="button" id="st-confirm-yes" data-action="studio_settings_set">Yes, raise it</button><button class="btn" type="button" id="st-confirm-no" data-local="cancel">Cancel</button></div>`;
  }
}

root.addEventListener("change", (e) => {
  if (!e.target.classList?.contains("st-off-box")) return;
  const input = e.target.closest("tr")?.querySelector('input[type="number"]');
  if (input) input.disabled = e.target.checked;
});
root.addEventListener("submit", (e) => {
  if (e.target.id !== "st-form") return;
  e.preventDefault();
  save(false);
});
root.addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset?.retry === "load") return load();
  if (t.dataset?.retry === "save") return save(false);
  if (t.id === "st-confirm-yes") return save(true);
  if (t.id === "st-confirm-no") return (document.getElementById("st-confirm-host").innerHTML = "");
  if (t.id === "st-history-more") {
    historyShown = Math.min(historyShown + 20, 500);
    return load();
  }
  if (t.dataset?.code) return showCode(t, t.dataset.code);
  const id = t.dataset?.approve ?? t.dataset?.decline ?? t.dataset?.delete;
  if (!id) return;
  t.disabled = true;
  try {
    // Decline is the route's "reject"; Delete removes a stale request. Both are kept in the history.
    const decision = t.dataset.approve ? "approve" : t.dataset.decline ? "reject" : "delete";
    await call(`/api/approve/${encodeURIComponent(id)}`, { body: { decision, via: "settings" }, keyed: true });
    await load();
  } catch (err) {
    t.disabled = false;
    writeFailed(err, "load");
  }
});
// A budget card decided in the chat, or a new request filed meanwhile: show the current state.
window.addEventListener("ss:approval", (e) => {
  if (e.detail?.kind === "budget") load();
});
load();
