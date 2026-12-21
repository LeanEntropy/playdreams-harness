// The image lightbox on a minimal DOM: a click on an img[data-full] opens it with that exact media
// URL, a backdrop click or Escape closes it, focus moves in and returns to the image,
// and the page stops scrolling while it is open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeLightbox, LIGHTBOX_CLASS, NOSCROLL_CLASS, wireLightbox } from "./studio-lightbox.js";

class Node {
  constructor(tag, doc) {
    Object.assign(this, { tagName: tag, doc, children: [], parent: null, attrs: {}, dataset: {} });
    this.listeners = {};
    this.style = {};
    const set = new Set();
    this.classList = {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
    };
  }
  set className(v) {
    for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  append(...kids) {
    for (const k of kids) {
      k.parent = this;
      this.children.push(k);
    }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  addEventListener(type, fn) {
    this.listeners[type] = [...(this.listeners[type] ?? []), fn];
  }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  /** Dispatch from `this` up through its parents, like a bubbling DOM event. */
  fire(type, extra = {}) {
    const e = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
    for (let n = this; n; n = n.parent) for (const fn of [...(n.listeners[type] ?? [])]) fn(e);
    for (const fn of [...(this.doc.listeners[type] ?? [])]) fn(e);
  }
  focus() {
    this.doc.activeElement = this;
  }
  closest(sel) {
    for (let n = this; n; n = n.parent)
      if (sel.includes("data-full") && n.dataset.full) return n;
    return null;
  }
}

function fakeDoc() {
  const doc = { listeners: {}, activeElement: null };
  doc.createElement = (t) => new Node(t, doc);
  doc.addEventListener = Node.prototype.addEventListener.bind(doc);
  doc.removeEventListener = Node.prototype.removeEventListener.bind(doc);
  doc.documentElement = new Node("html", doc);
  doc.body = new Node("body", doc);
  return doc;
}

const URL_ = "/media/sprite-studio/image/i-007.png";

function setup() {
  const doc = fakeDoc();
  const loads = [];
  const load = (u) => {
    loads.push(u);
    return Promise.resolve(`blob:${u}`);
  };
  const scope = new Node("section", doc);
  const img = new Node("img", doc);
  img.dataset.full = URL_;
  img.alt = "hero";
  scope.append(img);
  doc.body.append(scope);
  wireLightbox(scope, { doc, load });
  const box = () => doc.body.children.find((n) => n.classList.contains(LIGHTBOX_CLASS)) ?? null;
  return { doc, scope, img, loads, box };
}

test("a click on the image opens a modal dialog with the full-resolution media URL", async () => {
  const t = setup();
  t.img.fire("click");
  const box = t.box();
  assert.ok(box, "the lightbox is open");
  assert.equal(box.attrs.role, "dialog");
  assert.equal(box.attrs["aria-modal"], "true");
  assert.deepEqual(t.loads, [URL_], "the authenticated media path, the image's own data-full");
  await new Promise((r) => setImmediate(r));
  assert.equal(box.children[0].src, `blob:${URL_}`);
  assert.equal(box.children[0].alt, "hero");
  assert.equal(t.doc.activeElement, box, "focus moves into the dialog");
  assert.ok(t.doc.documentElement.classList.contains(NOSCROLL_CLASS), "the page does not scroll");
  closeLightbox();
});

test("a backdrop click closes it, a click on the image does not (it zooms), and focus returns", () => {
  const t = setup();
  t.img.fire("click");
  const box = t.box();
  box.children[0].fire("click");
  assert.ok(t.box(), "a click on the image keeps it open");
  box.fire("click");
  assert.equal(t.box(), null, "closed by a click on the backdrop");
  assert.equal(t.doc.activeElement, t.img, "focus is back on the image");
  assert.ok(!t.doc.documentElement.classList.contains(NOSCROLL_CLASS), "scrolling is back");
});

test("Escape closes it; Enter on the focused image opens it; a click elsewhere opens nothing", () => {
  const t = setup();
  t.img.fire("keydown", { key: "Enter" });
  assert.ok(t.box(), "Enter opens");
  t.box().fire("keydown", { key: "a" });
  assert.ok(t.box(), "another key leaves it open");
  t.box().fire("keydown", { key: "Escape" });
  assert.equal(t.box(), null, "Escape closes");
  assert.equal(t.doc.activeElement, t.img);
  assert.equal(t.doc.listeners.keydown.length, 0, "the Escape listener is removed");
  t.scope.fire("click");
  assert.equal(t.box(), null, "only an img[data-full] opens it");
});
