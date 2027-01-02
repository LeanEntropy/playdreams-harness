// The pane dividers on a minimal DOM: one separator per open pane (none while a pane is hidden or
// folded), keyboard and drag set the width through the store, clamped, and double-click resets it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DIVIDERS, mountDividers } from "./studio-dividers.js";
import { PANES } from "./studio-panes.js";
import { createStore, initialState } from "./studio-reducer.js";

class Node {
  constructor(cls = "") {
    Object.assign(this, { className: cls, hidden: false, attrs: {}, dataset: {}, listeners: {} });
    this.parent = null;
    this.kids = [];
    const vars = {};
    this.style = {
      vars,
      setProperty: (k, v) => {
        vars[k] = v;
      },
      removeProperty: (k) => delete vars[k],
    };
    this.rect = { left: 0, right: 0, width: 0 };
  }
  get classList() {
    const has = () => this.className.split(/\s+/);
    return {
      contains: (c) => has().includes(c),
      add: (c) => {
        if (!has().includes(c)) this.className += ` ${c}`;
      },
      remove: (c) => {
        this.className = has()
          .filter((x) => x !== c)
          .join(" ");
      },
    };
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  addEventListener(t, f) {
    this.listeners[t] = [...(this.listeners[t] ?? []), f];
  }
  fire(t, e = {}) {
    for (const f of this.listeners[t] ?? []) f({ preventDefault() {}, button: 0, ...e });
  }
  append(n) {
    n.parent = this;
    this.kids.push(n);
  }
  after(n) {
    n.parent = this.parent;
    const k = this.parent.kids;
    k.splice(k.indexOf(this) + 1, 0, n);
  }
  get previousSibling() {
    const k = this.parent?.kids ?? [];
    return k[k.indexOf(this) - 1] ?? null;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  all() {
    return [this, ...this.kids.flatMap((c) => c.all())];
  }
}

function page() {
  const app = new Node("app");
  const drawer = new Node("g-drawer");
  const chat = new Node("sc-panel");
  chat.rect = { left: 600, right: 1000, width: 400 };
  app.append(drawer);
  app.append(chat);
  const doc = {
    body: app,
    createElement: () => new Node(),
    querySelector: (sel) => app.all().find((n) => n.classList.contains(sel.slice(1))) ?? null,
  };
  globalThis.requestAnimationFrame = (f) => f();
  globalThis.cancelAnimationFrame = () => {};
  return { app, drawer, chat, doc };
}
const sepOf = (app, id) => app.kids.find((n) => n.dataset.pane === id);

test("a separator sits right after each open pane, hidden while the pane is closed or folded", () => {
  const { app, drawer, chat, doc } = page();
  drawer.hidden = true;
  const store = createStore(initialState({ tab: "gallery" }));
  const m = mountDividers(store, { doc });
  const c = sepOf(app, "chat");
  assert.ok(c, "content | chat has a divider");
  assert.equal(c.previousSibling, chat, "in the chat's own grid cell, after it");
  assert.equal(c.attrs.role, "separator");
  assert.equal(c.attrs["aria-orientation"], "vertical");
  assert.equal(c.attrs["aria-valuemin"], String(PANES.chat.min));
  assert.equal(c.tabIndex, 0, "focusable");
  assert.equal(c.hidden, false);
  assert.equal(sepOf(app, "detail").hidden, true, "no divider beside a hidden detail panel");
  drawer.hidden = false;
  m.sync();
  assert.equal(sepOf(app, "detail").hidden, false, "gallery | detail once it opens");
  chat.classList.add("sc-collapsed"); // the chat view folds it (the page's observer then syncs)
  m.sync();
  assert.equal(c.hidden, true, "a folded chat has no divider");
  // The Images list | stage split is gone, so its divider is too: only content | detail | chat.
  assert.equal(sepOf(app, "list"), undefined, "no list divider");
  assert.deepEqual(
    DIVIDERS.map((d) => d.id),
    ["detail", "chat"],
  );
});

test("keys nudge, drag sets, double-click resets: through the store, clamped, as CSS vars", () => {
  const { app, doc } = page();
  const store = createStore(initialState({ tab: "images" }));
  mountDividers(store, { doc });
  const c = sepOf(app, "chat");
  c.fire("keydown", { key: "ArrowLeft" });
  assert.equal(store.get().view.widths.chat, 416, "left grows a right-hand pane by 16");
  c.fire("keydown", { key: "ArrowRight", shiftKey: true });
  assert.equal(store.get().view.widths.chat, 352);
  assert.equal(app.style.vars["--w-chat"], "352px");
  assert.equal(c.attrs["aria-valuenow"], "352");
  c.fire("keydown", { key: "End" });
  assert.equal(store.get().view.widths.chat, PANES.chat.max);
  c.fire("pointerdown", { pointerId: 1 });
  c.fire("pointermove", { clientX: 950 }); // chat's right edge is 1000: 50 px, clamped to min
  assert.equal(store.get().view.widths.chat, PANES.chat.min);
  c.fire("pointermove", { clientX: 500 });
  assert.equal(store.get().view.widths.chat, 500);
  c.fire("pointerup", { pointerId: 1 });
  c.fire("pointermove", { clientX: 700 });
  assert.equal(store.get().view.widths.chat, 500, "no drag after release");
  c.fire("dblclick");
  assert.equal(store.get().view.widths.chat, undefined, "reset to the default");
  assert.equal(app.style.vars["--w-chat"], undefined);
});
