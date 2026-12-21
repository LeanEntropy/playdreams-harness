// P2: the shared lightbox zooms and pans (plan 2026-11-20 §6.9): wheel, + / - and double-click zoom
// within bounds, drag pans only when zoomed; a click on the image does not close, Escape, the close
// button and the backdrop do; focus returns. References open in it full size, and a reference with
// no bytes on this machine renders a placeholder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { refsBlock } from "./gallery-refs.js";
import {
  closeLightbox,
  LIGHTBOX_CLASS,
  lightboxView,
  MAX_ZOOM,
  MIN_ZOOM,
  wireLightbox,
} from "./studio-lightbox.js";

class Node {
  constructor(tag, doc) {
    Object.assign(this, { tagName: tag, doc, children: [], parent: null, attrs: {}, dataset: {} });
    Object.assign(this, { listeners: {}, style: {}, naturalWidth: 400, clientWidth: 100 });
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
  fire(type, extra = {}) {
    const e = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
    for (let n = this; n; n = n.parent) for (const fn of [...(n.listeners[type] ?? [])]) fn(e);
    for (const fn of [...(this.doc.listeners[type] ?? [])]) fn(e);
    return e;
  }
  focus() {
    this.doc.activeElement = this;
  }
  closest(sel) {
    for (let n = this; n; n = n.parent) if (sel.includes("data-full") && n.dataset.full) return n;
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

function setup(tag = "img", url = "/media/sprite-studio/image/i-001.png") {
  const doc = fakeDoc();
  const loads = [];
  const load = (u) => {
    loads.push(u);
    return Promise.resolve(`blob:${u}`);
  };
  const scope = new Node("section", doc);
  const opener = new Node(tag, doc);
  opener.dataset.full = url;
  scope.append(opener);
  doc.body.append(scope);
  wireLightbox(scope, { doc, load });
  const box = () => doc.body.children.find((n) => n.classList.contains(LIGHTBOX_CLASS)) ?? null;
  const img = () => box().children.find((n) => n.tagName === "img");
  const closeBtn = () => box().children.find((n) => n.tagName === "button");
  return { doc, scope, opener, loads, box, img, closeBtn };
}

test("wheel and + / - zoom within bounds; 0 and a double-click go back to fit", () => {
  const t = setup();
  t.opener.fire("click");
  assert.equal(lightboxView().scale, MIN_ZOOM, "opens fitted");
  t.img().fire("wheel", { deltaY: -100 });
  const once = lightboxView().scale;
  assert.ok(once > MIN_ZOOM, "wheel up zooms in");
  for (let i = 0; i < 40; i++) t.box().fire("keydown", { key: "+" });
  assert.equal(lightboxView().scale, MAX_ZOOM, "never past the max");
  for (let i = 0; i < 40; i++) t.img().fire("wheel", { deltaY: 100 });
  assert.equal(lightboxView().scale, MIN_ZOOM, "never below fit");
  t.box().fire("keydown", { key: "=" });
  t.box().fire("keydown", { key: "-" });
  assert.equal(lightboxView().scale, MIN_ZOOM);
  t.img().fire("dblclick");
  assert.equal(lightboxView().scale, 4, "double-click: 100% (natural 400 px shown at 100 px)");
  assert.match(t.img().style.transform, /scale\(4\)/);
  t.img().fire("dblclick");
  assert.equal(lightboxView().scale, MIN_ZOOM, "double-click again: fit");
  t.img().fire("dblclick");
  t.box().fire("keydown", { key: "0" });
  assert.deepEqual(lightboxView(), { scale: MIN_ZOOM, x: 0, y: 0 });
  closeLightbox();
});

test("drag pans only when zoomed", () => {
  const t = setup();
  t.opener.fire("click");
  t.img().fire("pointerdown", { clientX: 10, clientY: 10, button: 0 });
  t.box().fire("pointermove", { clientX: 60, clientY: 40 });
  t.box().fire("pointerup", {});
  assert.deepEqual(lightboxView(), { scale: MIN_ZOOM, x: 0, y: 0 }, "fitted: no pan");
  t.box().fire("keydown", { key: "+" });
  t.img().fire("pointerdown", { clientX: 10, clientY: 10, button: 0 });
  t.box().fire("pointermove", { clientX: 60, clientY: 40 });
  t.box().fire("pointerup", {});
  t.box().fire("pointermove", { clientX: 500, clientY: 500 });
  const v = lightboxView();
  assert.deepEqual([v.x, v.y], [50, 30], "moved by the drag, and only while the button is down");
  assert.match(t.img().style.transform, /translate\(50px, 30px\)/);
  closeLightbox();
});

test("a click on the image does not close; Escape, the close button and the backdrop do", () => {
  for (const how of ["escape", "button", "backdrop"]) {
    const t = setup();
    t.opener.fire("click");
    t.img().fire("click");
    assert.ok(t.box(), "a click on the image keeps it open");
    if (how === "escape") t.box().fire("keydown", { key: "Escape" });
    if (how === "button") t.closeBtn().fire("click");
    if (how === "backdrop") t.box().fire("click");
    assert.equal(t.box(), null, `closed by ${how}`);
    assert.equal(t.doc.activeElement, t.opener, "focus returns to what opened it");
  }
});

test("a reference button opens the lightbox with the reference's own URL", () => {
  const sha = "c".repeat(64);
  const url = `/api/art-studio/gallery/ref/${sha}`;
  const html = refsBlock([{ role: "style", sha256: sha, exact: true, available: true }]);
  assert.match(html, new RegExp(`<button[^>]*data-full="${url}"`));
  assert.match(html, /aria-label="[^"]*style[^"]*full size"/);
  const t = setup("button", url);
  const thumb = new Node("img", t.doc); // the thumbnail inside the button
  t.opener.append(thumb);
  thumb.fire("click");
  assert.ok(t.box());
  assert.deepEqual(t.loads, [url]);
  closeLightbox();
});

test("a reference with no bytes on this machine renders the placeholder, never a broken image", () => {
  const sha = "d".repeat(64);
  const html = refsBlock([
    { role: "pose", sha256: sha, exact: true, available: false, path: "concepts/<x>.png" },
  ]);
  assert.match(html, /Reference not available on this machine/);
  assert.match(html, /pose/);
  assert.ok(html.includes(sha.slice(0, 12)), "short sha256");
  assert.ok(html.includes("concepts/&lt;x&gt;.png"), "the recorded path, escaped");
  assert.doesNotMatch(html, /data-full|<img/);
});
