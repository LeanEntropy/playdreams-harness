// The studio chat sidebar's frame, in the Claude chat pattern scaled to a ~380px panel: docked on
// the right of the page grid at every width, never floating (folds to a slim strip; open or folded
// is the store's view.chat, so the fold button and studio_set_view { chat } are one control); a
// quiet header (title, connection dot, settings gear, collapse); the conversation (studio-chat-rows.js)
// with smooth auto-scroll that pauses when the artist scrolls up and a "Jump to latest" pill; a
// rounded composer (auto-growing, round send button, Enter sends, Shift+Enter newline, Esc blurs);
// a muted status row under it (session identity, approval mode → settings, a spinner while the
// session works). The settings menu holds the auto-approve cap and "send to another session".
// Below 1200px the Gallery detail panel and the chat take turns (the `ss:panel` event).
import { indicator, movable, needsTick } from "./studio-chat-model.js";
import { button, createRows, el } from "./studio-chat-rows.js";
import { heardOf, targetLabel, targetLink } from "./studio-chat-target.js";
import { agentName } from "./studio-delivery.js";
import { uiEvent } from "./studio-reducer.js";

export { el };
const NARROW = "(max-width: 1200px)";
const usd = (n) => `$${Number(n ?? 0).toFixed(2)}`;

/**
 * Build the panel into the page layout. `on` = { send(text), answer(row, option), retry(row),
 * move(linkId) }; `store` = the studio store (studio-ui.js), whose view.chat is open/folded;
 * `decorate(row)` → an extra node under a row (image cards, the thread tag) or null.
 */
export function chatView({ model, on, store, decorate, targetId = () => null }) {
  const panel = el("aside", "sc-panel");
  panel.id = "sc-panel";
  panel.setAttribute("aria-label", "Chat");
  const tab = button("sc-tab", "", "Open chat");
  const unread = el("span", "sc-unread");
  unread.hidden = true;
  // The folded strip on the right edge: a chevron pointing out (unfold) above the vertical label.
  const arrow = el("span", "sc-tab-arrow", "‹");
  arrow.setAttribute("aria-hidden", "true");
  tab.append(arrow, el("span", "sc-tab-label", "Chat"), unread);

  const body = el("div", "sc-body");
  const head = el("header", "sc-head");
  const dot = el("span", "sc-dot");
  dot.dataset.state = "connecting";
  dot.setAttribute("role", "img");
  const title = el("h2", "sc-title", "Chat");
  const gear = button("sc-icon sc-gear", "⚙", "Chat settings");
  gear.setAttribute("aria-expanded", "false");
  gear.setAttribute("aria-controls", "sc-menu");
  const close = button("sc-icon sc-close", "›", "Fold chat");
  close.setAttribute("aria-controls", "sc-panel");
  head.append(dot, title, gear, close);

  const menu = el("div", "sc-menu");
  menu.id = "sc-menu";
  menu.hidden = true;
  const capBox = el("section", "sc-menu-sec");
  capBox.append(el("h3", null, "Auto-approve paid requests"));
  const moveBox = el("section", "sc-menu-sec");
  const moveRow = el("div", "sc-move-row");
  moveBox.append(el("h3", null, "Send to another session"), moveRow);
  menu.append(capBox, moveBox);

  const log = el("div", "sc-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  log.tabIndex = 0;
  const empty = el("div", "sc-empty", "Ask for a change, a new take or feedback. Messages go to your terminal session.");
  log.append(empty);
  const jump = button("sc-jump", "Jump to latest ↓");
  jump.hidden = true;
  const alert = el("div", "sc-alert");
  alert.setAttribute("role", "status");
  const form = el("form", "sc-composer");
  const input = el("textarea", "sc-input");
  input.rows = 1;
  input.placeholder = "Type a message…";
  input.setAttribute("aria-label", "Message");
  const send = el("button", "sc-send", "↑");
  send.type = "submit";
  send.disabled = true;
  send.setAttribute("aria-label", "Send message");
  form.append(input, send);
  const status = el("div", "sc-statusbar");
  const who = el("span", "sc-ident");
  const mode = button("sc-mode", "", "Approval settings");
  const spin = el("span", "sc-spin");
  spin.setAttribute("aria-label", "the session is working");
  spin.hidden = true;
  status.append(who, mode, spin);
  body.append(head, menu, log, jump, alert, form, status);
  panel.append(tab, body);
  // The shell's placeholder frame (sprite-studio-shell-first-paint.mjs) holds this place until now.
  const held = document.getElementById?.("sc-panel");
  if (held) held.replaceWith(panel);
  else (document.querySelector(".app") ?? document.body).append(panel);

  let links = [];
  let caps = [];
  let open = false;
  // Folded for the Gallery detail on a narrow screen: a layout turn, not the viewer's choice.
  let autoCollapsed = false;
  let unseen = 0;
  let primed = false; // history is not "unread": only replies after the first load count
  let stick = true;

  const linkOf = (id) => links.find((l) => l.linkId === id);
  // The tab's own session (its opener) first, then the last one that replied.
  const currentLink = () =>
    targetLink(links, targetId()) ?? linkOf(model.rows.findLast((r) => r.linkId)?.linkId) ?? links[0];
  const nameOf = (id) => agentName(linkOf(id) ?? currentLink());
  const canMove = (current) => Boolean(globalThis.SS_PAGE?.pageKey) && links.some((l) => l.linkId !== current);
  // The same row drawing for another log (an image thread's), over its own model.
  const rowsFor = (lg, md, deco) =>
    createRows({ log: lg, model: md, nameOf, linkOf, canMove, decorate: deco, on: { ...on, showMove: () => showMenu(true) } });
  const rows = rowsFor(log, model, decorate);
  const reduced = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const toBottom = (smooth) => log.scrollTo({ top: log.scrollHeight, behavior: smooth && !reduced() ? "smooth" : "auto" });

  // Paint the fold from the store's view.chat and the narrow-screen turn.
  function paint() {
    const was = open;
    open = store.get().view.chat !== false && !autoCollapsed;
    panel.classList.toggle("sc-collapsed", !open);
    tab.setAttribute("aria-expanded", String(open));
    close.setAttribute("aria-expanded", String(open));
    if (open) {
      unseen = 0;
      unread.hidden = true;
      if (!was) window.dispatchEvent(new CustomEvent("ss:panel", { detail: { who: "chat", open: true } }));
    }
  }
  // The fold button and the strip set the viewer's choice; studio_set_view { chat } lands here too.
  function setOpen(v) {
    autoCollapsed = false;
    store.dispatch(uiEvent("studio_set_view", { chat: v }));
    paint();
  }
  store.subscribe((s, prev) => {
    if (s.view.chat === prev.view.chat) return;
    autoCollapsed = false;
    paint();
  });
  paint();
  tab.addEventListener("click", () => {
    setOpen(true);
    input.focus({ preventScroll: true });
  });
  close.addEventListener("click", () => setOpen(false));
  // Narrow screens: the Gallery detail panel and the chat take turns; the chat comes back after.
  window.addEventListener("ss:panel", (e) => {
    if (e.detail?.who !== "detail") return;
    if (e.detail.open && open && globalThis.matchMedia?.(NARROW).matches) {
      autoCollapsed = true;
      paint();
    } else if (!e.detail.open && autoCollapsed) {
      autoCollapsed = false;
      paint();
    }
  });
  function showMenu(v) {
    menu.hidden = !v;
    gear.setAttribute("aria-expanded", String(v));
    if (v) render();
  }
  gear.addEventListener("click", () => showMenu(menu.hidden));
  mode.addEventListener("click", () => showMenu(true));

  const grow = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    send.disabled = !input.value.trim();
  };
  input.addEventListener("input", grow);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    grow();
    stick = true;
    on.send(text);
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      form.requestSubmit();
    } else if (ev.key === "Escape") input.blur();
  });
  log.addEventListener("scroll", () => {
    stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    if (stick) jump.hidden = true;
  });
  jump.addEventListener("click", () => {
    stick = true;
    jump.hidden = true;
    toBottom(true);
  });

  function renderMove(now) {
    moveRow.replaceChildren();
    if (!globalThis.SS_PAGE?.pageKey)
      return moveRow.append(el("p", "sc-hint", "Open the studio from the terminal (studio_open) to move messages."));
    if (!links.length) return moveRow.append(el("p", "sc-hint", "No terminal session connected."));
    const pick = el("select", "sc-move-link");
    pick.id = "sc-move-link";
    for (const l of links) {
      const o = el("option", null, [l.linkId, l.client ?? "?", l.branch ?? ""].join(" · "));
      o.value = l.linkId;
      o.title = o.textContent;
      pick.append(o);
    }
    const label = el("label", "sc-sub", "Session");
    label.htmlFor = pick.id;
    const syncTitle = () => {
      pick.title = pick.selectedOptions[0]?.textContent ?? "";
    };
    pick.addEventListener("change", syncTitle);
    syncTitle();
    const waiting = movable(model, now).length;
    moveRow.append(label, pick);
    if (!waiting) return moveRow.append(el("p", "sc-hint", "No message is waiting for a session right now."));
    const go = button("btn sc-move", `Move ${waiting} waiting message${waiting > 1 ? "s" : ""} here`);
    go.addEventListener("click", () => on.move(pick.value));
    moveRow.append(go);
  }

  function renderStatus(now) {
    const l = currentLink();
    who.textContent = l ? targetLabel(l) : "No session connected";
    who.title = who.textContent;
    const cap = l ? caps.find((c) => c.linkId === l.linkId) : null;
    mode.textContent = cap?.usd > 0 ? `Auto-approve up to ${usd(cap.usd)}` : "Ask before paid requests";
    spin.hidden = !indicator(model, now);
  }

  let timer = null;
  function render(now = Date.now()) {
    const added = rows.render(now);
    if (added && primed && !open) unseen++;
    empty.hidden = model.rows.length > 0;
    const heard = heardOf(currentLink());
    title.textContent = links.length || currentLink() ? `Chat with ${nameOf()}${heard ? ` · ${heard}` : ""}` : "Chat";
    if (added) {
      if (stick) toBottom(primed);
      else jump.hidden = false;
    }
    unread.hidden = open || !unseen;
    unread.textContent = unseen ? String(unseen) : "";
    renderStatus(now);
    if (!menu.hidden) renderMove(now);
    clearTimeout(timer);
    if (needsTick(model, now)) timer = setTimeout(render, 1000);
  }

  return {
    panel,
    body,
    log,
    rowsFor,
    links: () => links,
    capBox,
    render,
    forget: rows.forget,
    setLinks(l) {
      links = Array.isArray(l) ? l : [];
      render();
      primed = true;
    },
    setCaps(c) {
      caps = Array.isArray(c) ? c : [];
      renderStatus(Date.now());
    },
    setConnection(state, text) {
      dot.dataset.state = state;
      dot.title = text;
      dot.setAttribute("aria-label", text);
    },
    say(text) {
      alert.textContent = text ?? "";
      if (stick) toBottom(false); // the alert line shrinks the log: keep the latest in view
    },
    restore(text) {
      if (!input.value) input.value = text;
      grow();
    },
  };
}
