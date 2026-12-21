// The conversation, drawn from the chat model (studio-chat-model.js) in the Claude chat pattern:
// the artist's messages are soft right-aligned bubbles with a delivery line under them; each one is
// followed by an assistant "turn" — avatar + name, the session's step lines (collapsible, like
// tool-use rows), a thinking indicator while it works, then the reply as unbubbled prose with copy
// and time on hover. Every string goes in with textContent (renderText builds its nodes the same way).
import { statusOf, turnOf } from "./studio-chat-model.js";
import { renderText } from "./studio-chat-text.js";
import { pullHint } from "./studio-delivery.js";

export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
export const button = (cls, text, label) => {
  const b = el("button", cls, text);
  b.type = "button";
  if (label) b.setAttribute("aria-label", label);
  return b;
};
const clock = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
function copyAction(text) {
  const b = button("sc-act", "Copy", "Copy reply");
  b.addEventListener("click", () =>
    navigator.clipboard?.writeText(text).then(
      () => {
        b.textContent = "Copied";
        setTimeout(() => {
          b.textContent = "Copy";
        }, 1500);
      },
      () => {
        b.textContent = "Copy failed";
      },
    ),
  );
  return b;
}

/**
 * createRows({ log, model, nameOf(linkId), linkOf(linkId), canMove(linkId), on, decorate }) →
 * { render(now) }. `on` = { answer(row, option), retry(row), showMove() }; `decorate(row)` adds a
 * node under a row's text (image cards, a thread tag) or returns null. render returns true when
 * it added nodes.
 */
export function createRows({ log, model, nameOf, linkOf, canMove, on, decorate = () => null }) {
  const users = new Map(); // message row → { root, foot }
  const turns = new Map(); // chatId → turn parts
  const replies = new Set();

  function userRow(row) {
    const root = el("div", "sc-user");
    const bubble = el("div", "sc-bubble");
    bubble.append(renderText(row.text));
    const foot = el("div", "sc-foot");
    const extra = decorate(row);
    root.append(...[bubble, extra, foot].filter(Boolean));
    return { root, foot };
  }

  function turnFor(chatId, after) {
    let t = turns.get(chatId);
    if (t) return t;
    const root = el("div", "sc-turn");
    const who = el("div", "sc-who");
    const avatar = el("span", "sc-avatar");
    avatar.setAttribute("aria-hidden", "true");
    const name = el("span", "sc-name");
    who.append(avatar, name);
    const steps = el("details", "sc-steps");
    steps.open = true;
    const summary = el("summary");
    const list = el("ol", "sc-step-list");
    steps.append(summary, list);
    const thinking = el("div", "sc-thinking");
    thinking.setAttribute("role", "status");
    const body = el("div", "sc-turn-body");
    root.append(who, steps, thinking, body);
    if (after?.isConnected) after.after(root);
    else log.append(root);
    t = { root, avatar, name, steps, summary, list, thinking, body, shown: 0, closed: false };
    turns.set(chatId, t);
    return t;
  }

  function reply(row, t) {
    const block = el("div", "sc-reply");
    const prose = el("div", "sc-prose");
    if (row.type === "ask") {
      prose.append(renderText(row.question));
      const opts = el("div", "sc-opts");
      for (const opt of row.options) {
        const o = button("sc-opt", opt);
        o.addEventListener("click", () => {
          for (const x of opts.querySelectorAll("button")) x.disabled = true;
          o.classList.add("chosen");
          on.answer(row, opt);
        });
        opts.append(o);
      }
      prose.append(opts);
    } else prose.append(renderText(row.text));
    const extra = decorate(row);
    if (extra) prose.append(extra);
    const acts = el("div", "sc-actions");
    if (row.type === "reply") acts.append(copyAction(row.text));
    acts.append(el("time", "sc-time", clock(row.at)));
    block.append(prose, acts);
    t.body.append(block);
  }

  function foot(n, row, now) {
    const s = statusOf(model, row, now);
    n.root.dataset.status = s.key;
    n.foot.replaceChildren();
    const add = (text, cls) => n.foot.append(el("span", cls, text));
    if (s.key === "sending") add("Sending…");
    else if (s.key === "failed") {
      add("Not delivered — ", "sc-bad");
      const r = button("sc-link", "Retry");
      r.addEventListener("click", () => on.retry(row));
      n.foot.append(r);
    } else if (s.key === "queued") add("Waiting for a terminal session to connect");
    else if (s.key === "reading") add("Read");
    else if (s.key === "delivered") {
      add("Delivered");
      if (s.slow) {
        add(" · waiting for the terminal session — it may be busy", "sc-hint");
        if (s.delivery === "pull") add(pullHint(linkOf(s.targetLinkId)), "sc-hint");
        if (canMove(s.targetLinkId)) {
          const m = button("sc-link", "Send to another session…");
          m.addEventListener("click", on.showMove);
          n.foot.append(" ", m);
        }
      }
    }
    n.foot.append(el("time", "sc-time", clock(row.at)));
  }

  function paintTurn(t, chatId, linkId, now) {
    t.linkId = linkId ?? t.linkId;
    const name = nameOf(t.linkId);
    t.name.textContent = name;
    t.avatar.textContent = name.slice(0, 1).toUpperCase();
    const { steps, thinking } = turnOf(model, chatId, now);
    for (const s of steps.slice(t.shown)) t.list.append(el("li", null, s.label));
    t.shown = steps.length;
    t.steps.hidden = !steps.length;
    t.summary.textContent = thinking ? `Working · ${steps.length} step${steps.length === 1 ? "" : "s"}` : `${steps.length} step${steps.length === 1 ? "" : "s"}`;
    if (!thinking && t.body.childElementCount && !t.closed) {
      t.steps.open = false; // collapse the steps once the reply is in, like a finished tool row
      t.closed = true;
    }
    t.thinking.hidden = !thinking;
    if (thinking) {
      const text =
        thinking === "reading"
          ? `${name} is reading your message…`
          : steps.length
            ? "Working…"
            : "Thinking…";
      t.thinking.replaceChildren(el("span", "sc-spark"), el("span", null, text));
    }
  }

  function render(now) {
    let added = false;
    for (const row of model.rows) {
      if (row.type === "message") {
        let n = users.get(row);
        if (!n) {
          n = userRow(row);
          users.set(row, n);
          log.append(n.root);
          added = true;
        }
        foot(n, row, now);
        if (!row.chatId) continue;
        const { steps, thinking } = turnOf(model, row.chatId, now);
        if (steps.length || thinking || turns.has(row.chatId)) {
          const fresh = !turns.has(row.chatId);
          const t = turnFor(row.chatId, n.root);
          paintTurn(t, row.chatId, t.linkId ?? model.states.get(row.chatId)?.targetLinkId, now);
          added ||= fresh;
        }
      } else if (!replies.has(row)) {
        replies.add(row);
        const owner = model.rows.find((r) => r.type === "message" && r.chatId === row.chatId);
        const t = turnFor(row.chatId ?? `solo_${replies.size}`, owner ? users.get(owner)?.root : null);
        reply(row, t);
        paintTurn(t, row.chatId, row.linkId, now);
        added = true;
      }
    }
    return added;
  }
  /** Take a failed message's bubble out (Retry sends its text again as a new row). */
  function forget(row) {
    users.get(row)?.root.remove();
    users.delete(row);
  }
  return { render, forget };
}
