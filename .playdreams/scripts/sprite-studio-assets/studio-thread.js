// Image threads in the chat sidebar ("Work on this"). workOn(args) asks the host's studio_work_on
// action (the one resolver: a Gallery-only file is imported once) and opens that image's thread:
// the conversation area then shows the image card and the thread's OWN history, paged from
// /api/chat/history?thread=<id> (never a filter of the global window), and the composer sends with
// that threadId. The host stamps the image onto every thread message; this page never sends an
// imageId, and an answer to a question goes out with its askId only, so it lands in the question's
// thread whichever thread is open. decorate(row) draws a reply's `images` as cards (each with its
// own Work on this) and, in the main stream, tags a thread row with its image.
import { apiFetch, mediaBlobUrl } from "./ss-common.js";
import { post, tabId, get } from "./studio-chat-http.js";
import { pinned } from "./studio-chat-target.js";
import { acceptLocal, addLocal, applyEvent, createChatModel, failLocal, removeRow } from "./studio-chat-model.js";
import { SECRET_SENT, SECRET_WARNING, secretGate } from "./studio-chat-secret.js";
import { button, el } from "./studio-chat-rows.js";
import { uiEvent } from "./studio-reducer.js";

const KEY = "ss.thread";
const PAGE = 50;

/** The "Work on this" button's call (also every card's): resolve, open the thread, show it. */
export async function workOn(args) {
  try {
    const { result } = await post("/api/action/studio_work_on", args);
    window.dispatchEvent(new CustomEvent("ss:thread", { detail: result }));
    return result;
  } catch (e) {
    window.dispatchEvent(new CustomEvent("ss:thread", { detail: { error: e.message } }));
    return null;
  }
}

/** One collection image: thumbnail through the authenticated media path, name, Work on this. */
export function imageCard(imageId, { work = true } = {}) {
  const card = el("figure", "sc-card");
  const box = el("div", "sc-card-art checker");
  const img = el("img");
  img.alt = imageId;
  img.tabIndex = 0;
  box.append(img);
  const cap = el("figcaption", "sc-card-cap", imageId);
  card.append(box, cap);
  if (work) {
    const b = button("btn sc-work", "Work on this", `Work on ${imageId}`);
    b.dataset.action = "studio_work_on";
    b.dataset.image = imageId;
    b.addEventListener("click", () => workOn({ image_id: imageId }));
    card.append(b);
  }
  apiFetch(`images/${encodeURIComponent(imageId)}`)
    .then(({ image }) => {
      cap.textContent = `${image.displayName} · ${imageId}`;
      img.dataset.full = image.url;
      return mediaBlobUrl(image.url);
    })
    .then(
      (u) => {
        img.src = u;
      },
      () => {
        img.alt = `${imageId} failed to load`;
      },
    );
  return card;
}

/** The extra node under a chat row: result cards, and (main stream) the row's image tag. */
export function decorate(row, { tag = false } = {}) {
  const parts = [];
  if (tag && row.imageId) {
    const t = button("sc-link sc-thread-tag", `on ${row.imageId}`, `Open the thread for ${row.imageId}`);
    t.addEventListener("click", () => workOn({ image_id: row.imageId }));
    parts.push(t);
  }
  if (row.type === "reply" && row.images?.length) {
    const cards = el("div", "sc-cards");
    for (const id of row.images) cards.append(imageCard(id));
    parts.push(cards);
  }
  if (!parts.length) return null;
  const box = el("div", "sc-deco");
  box.append(...parts);
  return box;
}

/** The thread pane inside the chat view: open(), send(), onChat(), setLinks(), restore(). */
export function createThread({ view, store }) {
  const pane = el("section", "sc-thread");
  pane.hidden = true;
  pane.setAttribute("aria-label", "Image thread");
  const head = el("div", "sc-thread-head");
  const back = button("sc-link sc-thread-back", "← All messages", "Back to all messages");
  const title = el("b", "sc-thread-title");
  head.append(back, title);
  const cardBox = el("div", "sc-thread-card");
  const note = el("p", "sc-hint sc-thread-note", "No Claude Code session is connected. Messages wait here and go to Jen when a session connects.");
  note.hidden = true;
  const earlier = button("sc-link sc-thread-earlier", "Load earlier messages");
  earlier.hidden = true;
  const log = el("div", "sc-log sc-thread-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  pane.append(head, cardBox, note, earlier, log);
  view.log.before(pane);

  let cur = null; // { threadId, imageId, model, rows, entries, cursor }
  let links = [];
  const ctx = () => ({ tabId, now: Date.now() });

  function rebuild() {
    cur.model = createChatModel();
    log.replaceChildren();
    cur.rows = view.rowsFor(log, cur.model, (row) => decorate(row));
    for (const e of cur.entries) applyEvent(cur.model, e, ctx());
    for (const s of cur.states) applyEvent(cur.model, { kind: "state", ...s }, ctx());
    for (const r of cur.model.rows) if (r.type === "message" && !cur.model.states.has(r.chatId)) cur.model.answered.add(r.chatId);
    render();
    log.scrollTop = log.scrollHeight;
  }
  function render() {
    if (!cur) return;
    cur.rows.render(Date.now());
    earlier.hidden = cur.cursor === null;
    note.hidden = links.length > 0;
  }
  const page = (threadId, before) =>
    get(`/api/chat/history?thread=${encodeURIComponent(threadId)}&limit=${PAGE}${before ? `&before=${before}` : ""}`);

  async function open({ threadId, imageId }) {
    if (typeof threadId !== "string" || typeof imageId !== "string") return;
    store.dispatch(uiEvent("studio_set_view", { chat: true }));
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ threadId, imageId }));
    } catch {}
    view.panel.classList.add("sc-in-thread");
    pane.hidden = false;
    title.textContent = `Working on ${imageId}`;
    cardBox.replaceChildren(imageCard(imageId, { work: false }));
    cur = { threadId, imageId, entries: [], states: [], cursor: null };
    try {
      const h = await page(threadId);
      if (cur?.threadId !== threadId) return;
      Object.assign(cur, { entries: h.entries ?? [], states: h.states ?? [], cursor: h.nextCursor ?? null });
    } catch (e) {
      view.say(e.message);
    }
    if (cur?.threadId === threadId) rebuild();
  }
  function close() {
    cur = null;
    try {
      sessionStorage.removeItem(KEY);
    } catch {}
    view.panel.classList.remove("sc-in-thread");
    pane.hidden = true;
    log.replaceChildren();
  }
  back.addEventListener("click", close);
  earlier.addEventListener("click", async () => {
    if (!cur || cur.cursor === null) return;
    const { threadId } = cur;
    try {
      const h = await page(threadId, cur.cursor);
      if (cur?.threadId !== threadId) return;
      cur.entries = [...(h.entries ?? []), ...cur.entries];
      cur.cursor = h.nextCursor ?? null;
      rebuild();
      log.scrollTop = 0;
    } catch (e) {
      view.say(e.message);
    }
  });
  window.addEventListener("ss:thread", (e) => {
    if (e.detail?.error) view.say(e.detail.error);
    else open(e.detail ?? {});
  });

  return {
    open,
    close,
    current: () => (cur ? { threadId: cur.threadId, imageId: cur.imageId } : null),
    /** The composer while a thread is open: sends with its threadId. false → not handled. */
    send(text) {
      if (!cur) return false;
      const { threadId, model } = cur;
      const row = addLocal(model, { text, tabId, now: Date.now() });
      render();
      post("/api/chat", pinned(secretGate.body(text, { tabId, text, threadId }))).then(
        (r) => {
          secretGate.sent(text);
          acceptLocal(model, row.localId, r, Date.now());
          if (r.redacted) view.say(SECRET_SENT);
        },
        (e) => {
          if (!secretGate.refused(e, text)) {
            failLocal(model, row.localId);
            return view.say(e.message);
          }
          removeRow(model, row); // nothing was stored: the draft returns to the composer
          view.restore(text);
          view.say(SECRET_WARNING);
        },
      ).finally(render);
      return true;
    },
    /** A live `chat` event: thread rows by their threadId; states and steps by a known chatId. */
    onChat(e) {
      if (!cur || !e) return;
      const known = cur.model.rows.some((r) => r.chatId === e.chatId);
      if (e.threadId === cur.threadId || ((e.kind === "state" || e.kind === "activity") && known)) {
        if (e.threadId === cur.threadId && e.kind !== "state") cur.entries.push(e);
        applyEvent(cur.model, e, ctx());
        render();
        log.scrollTop = log.scrollHeight;
      }
    },
    setLinks(l) {
      links = Array.isArray(l) ? l : [];
      render();
    },
    /** After a reload: the thread this tab had open. */
    restore() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
        if (saved) open(saved);
      } catch {}
    },
  };
}
