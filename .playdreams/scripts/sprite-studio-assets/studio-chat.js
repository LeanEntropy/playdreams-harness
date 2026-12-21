// Studio chat (Task 1.3): the transport behind the chat sidebar. It posts /api/chat, reads the
// replies, chat_ask options and delivery states the host sends over the /api/live stream into the
// pure chat model (studio-chat-model.js), and lets the view (studio-chat-view.js) draw them. It
// also answers this tab's studio_state and capture requests. Active only when the page was opened
// through the playdreams server (studio_open), which supplies the host generation; a studio served
// by the standalone Companion shows no panel. Every artist or session string is set with
// textContent, never innerHTML. The live stream is opened as this tab (?tab=), the page reports its
// focus, and `ui` events go through the studio store (studio-ui.js) the buttons use. An image
// thread ("Work on this", studio-thread.js) takes over the conversation area while it is open.
import { ready, sessionToken } from "./ss-common.js";
import { approvalCards } from "./studio-approval.js";
import { answerCapture } from "./studio-capture.js";
import { generation, get, headers, post, tabId } from "./studio-chat-http.js";
import { openerOf, pinned, setOpener } from "./studio-chat-target.js";
import {
  acceptLocal,
  addLocal,
  applyEvent,
  chatOffReason,
  createChatModel,
  failLocal,
  mergeHistory,
  movable,
  removeRow,
} from "./studio-chat-model.js";
import { SECRET_SENT, SECRET_WARNING, secretGate } from "./studio-chat-secret.js";
import { chatView, el } from "./studio-chat-view.js";
import { wireLightbox } from "./studio-lightbox.js";
import { snapshot } from "./studio-reducer.js";
import { createThread, decorate } from "./studio-thread.js";
import { applyUiEvent, home, studio } from "./studio-ui.js";

let lastError = null;
window.addEventListener("error", (e) => {
  lastError = String(e.message ?? "error").slice(0, 500);
});

// The first paint's gate (sprite-studio-shell-first-paint.mjs): heavy loaders (the 3D runtime, model
// downloads) wait on SS_CHAT_SETTLED, which resolves once the live stream has an outcome or the page
// has no chat at all. Without a chat, the shell's placeholder frame goes too.
const settle = () => globalThis.SS_CHAT_SETTLE?.();
function noChat() {
  document.querySelector("#sc-panel[data-skeleton]")?.remove();
  settle();
}

function banner(text) {
  const b = el("div", "sc-banner", text);
  b.setAttribute("role", "alert");
  document.body.prepend(b);
}

export function startChat() {
  const model = createChatModel();
  const ctx = () => ({ tabId, now: Date.now() });
  async function send(text) {
    view.say("");
    if (thread.send(text)) return;
    const row = addLocal(model, { text, tabId, now: Date.now() });
    view.render();
    try {
      // The page key rides along: a typed `approve budget <id>` needs it (the host checks it).
      const key = globalThis.SS_PAGE?.pageKey;
      const r = await post("/api/chat", pinned(secretGate.body(text, { tabId, text })), key ? { "x-pd-page-key": key } : undefined);
      secretGate.sent(text);
      acceptLocal(model, row.localId, r, Date.now());
      if (r.redacted) view.say(SECRET_SENT);
    } catch (e) {
      if (secretGate.refused(e, text)) {
        // Nothing was stored: the bubble goes, the draft returns to the composer.
        view.forget(row);
        removeRow(model, row);
        view.restore(text);
        view.say(SECRET_WARNING);
      } else {
        failLocal(model, row.localId); // the bubble reads "Not delivered — Retry"
        view.say(e.message);
      }
    }
    view.render();
  }
  const view = chatView({
    model,
    targetId: openerOf,
    store: studio,
    decorate: (row) => decorate(row, { tag: true }),
    on: {
      send,
      retry(row) {
        view.forget(row);
        removeRow(model, row);
        send(row.text);
      },
      async answer(row, option) {
        try {
          await post("/api/chat", pinned({ tabId, text: option, askId: row.askId }));
        } catch (e) {
          view.say(e.message);
        }
      },
      // "Send to another session" is a human-only page-key route, never an MCP tool.
      async move(linkId) {
        const key = globalThis.SS_PAGE?.pageKey;
        if (!key) return;
        let ok = true;
        for (const r of movable(model, Date.now())) {
          if (model.states.get(r.chatId)?.targetLinkId === linkId) continue;
          await post("/api/chat/retarget", { chatId: r.chatId, linkId }, { "x-pd-page-key": key }).catch((e) => {
            ok = false;
            view.say(e.message);
          });
        }
        // Later messages follow the artist's choice.
        if (ok) {
          setOpener(linkId);
          view.render();
        }
      },
    },
  });
  const thread = createThread({ view, store: studio });
  wireLightbox(view.panel); // image cards in the chat and the thread open full screen
  // Paid requests from a terminal session wait in the conversation for the artist's Approve.
  const approvals = approvalCards({
    log: view.log,
    settings: view.capBox,
    post,
    get,
    say: view.say,
    onAdd: () => {
      view.log.scrollTop = view.log.scrollHeight;
    },
    onCaps: view.setCaps,
  });
  approvals.load();
  let links = [];
  let live = false;
  // Chat events the stream delivers before the history has landed wait here (null once it has).
  let held = [];
  let liveLinks = false;
  // With the live stream up, the header dot names whether any terminal session is connected.
  const showLinks = () => {
    if (live) view.setConnection(links.length ? "on" : "none", links.length ? "Connected" : "No session connected");
    thread.setLinks(links);
  };

  async function answerState(d) {
    if (d.tabId ? d.tabId !== tabId : !document.hasFocus()) return;
    const q = new URLSearchParams(location.search);
    await post("/api/state", {
      requestId: d.requestId,
      tabId,
      route: location.pathname + location.search,
      ...snapshot(studio.get()),
      // The Keys page adds its own: route, open groups, editable; never row text (keys-view.js).
      ...(typeof globalThis.ssPageState === "function" ? { page: globalThis.ssPageState() } : {}),
      query: Object.fromEntries(q),
      visible: [],
      modal: document.querySelector("dialog[open]")?.id || null,
      playback: null,
      lastError,
    }).catch(() => {});
  }
  function onEvent(event, data) {
    if (event === "chat" && held) held.push(data);
    else if (event === "chat") {
      applyEvent(model, data, ctx());
      view.render();
      thread.onChat(data);
    } else if (event === "links") {
      links = Array.isArray(data?.links) ? data.links : [];
      liveLinks = true;
      view.setLinks(links);
      showLinks();
    } else if (event === "state-request") answerState(data);
    else if (event === "capture-request") answerCapture(data, tabId, post);
    // A session's studio_work_on opens the thread here; every other ui event drives the store.
    else if (event === "ui" && data?.action === "studio_work_on") {
      if (data.tabId === tabId) thread.open(data.args ?? {});
    } else if (event === "ui" && data?.action === "studio_sprites_open") {
      // A session's studio_sprites_open lands this tab on the Sprites page in that mode.
      const query = String(data.args?.query ?? "");
      if (data.tabId === tabId && /^\?[a-z]+=[A-Za-z0-9%:_-]+$/.test(query)) location.assign(`/art-studio${query}`);
    } else if (event === "ui") applyUiEvent(data, tabId);
    // A chat-side art change (art_star, art_set_source): the Gallery repaints at once (ss:art).
    else if (event === "art") window.dispatchEvent(new CustomEvent("ss:art", { detail: data }));
    // A studio plugin's page event (lib/studio-plugins.mjs): its own page script listens.
    else if (event === "plugin") window.dispatchEvent(new CustomEvent("ss:plugin", { detail: data }));
    else if (event === "approval") {
      approvals.show(data);
      // A page that asked for this approval (the Images page's Generate) waits on its decision.
      window.dispatchEvent(new CustomEvent("ss:approval", { detail: data }));
    }
  }

  async function connectLive() {
    let res;
    try {
      res = await fetch(`/api/live?tab=${encodeURIComponent(tabId)}&page=${encodeURIComponent(home)}`, { headers: headers(), cache: "no-store" });
    } catch {
      res = null;
    }
    settle();
    if (res?.status === 409 || res?.status === 403) {
      view.setConnection("off", "Studio restarted: reopen it from the terminal");
      view.say("The studio restarted. Reopen it from the terminal (studio_open).");
      return;
    }
    if (!res?.ok || !res.body) {
      view.setConnection("retry", "Disconnected, retrying");
      return setTimeout(connectLive, 3000);
    }
    live = true;
    showLinks();
    if (document.hasFocus()) reportFocus();
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      buf += value;
      for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(frame)?.[1];
        const raw = /^data: (.*)$/m.exec(frame)?.[1];
        try {
          onEvent(ev, raw ? JSON.parse(raw) : null);
        } catch {}
      }
    }
    live = false;
    view.setConnection("retry", "Disconnected, retrying");
    setTimeout(connectLive, 3000);
  }

  const reportFocus = () => post("/api/focus", { tabId }).catch(() => {});
  window.addEventListener("focus", reportFocus);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") reportFocus();
  });

  // The live stream opens at once, in parallel with the history; the history fills the log when it
  // arrives, and anything the stream delivered meanwhile is applied after it, in order (mergeHistory).
  connectLive();
  const landed = (h) => {
    const late = mergeHistory(model, h, held, ctx());
    held = null;
    if (!liveLinks) {
      links = Array.isArray(h?.links) ? h.links : [];
      view.setLinks(links);
      thread.setLinks(links);
    }
    if (h) thread.restore();
    for (const e of late) thread.onChat(e);
    view.render();
  };
  fetch("/api/chat/history", { headers: headers(), cache: "no-store" })
    .then((r) => r.json())
    .then(landed, () => landed(null));
}

ready().then((boot) => {
  if (boot && boot.ok === false) {
    banner(boot.code === "ALREADY_USED" ? "this link was already used" : boot.error);
    return noChat();
  }
  const off = chatOffReason({
    token: sessionToken(),
    generation: generation(),
    pageKey: globalThis.SS_PAGE?.pageKey,
  });
  if (off) banner(off);
  if (!off && sessionToken() && generation()) startChat();
  else noChat();
});
