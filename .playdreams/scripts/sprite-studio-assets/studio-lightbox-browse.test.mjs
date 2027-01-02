// Arrow-key browsing in the image lightbox: gridStepper walks the page grid's tiles in on-screen
// order (skipping tiles it cannot show, stopping at the ends), and the open lightbox steps on
// ArrowLeft / ArrowRight only when it has a step, no modifier is held and focus is not in a field.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeLightbox, gridStepper, openLightbox, wireLightbox } from "./studio-lightbox.js";

function fakeDoc() {
  const doc = { listeners: {}, activeElement: null };
  const node = (tag) => {
    const n = { tagName: tag, children: [], parent: null, attrs: {}, dataset: {}, style: {} };
    n.listeners = {};
    const set = new Set();
    n.classList = {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
    };
    n.setAttribute = (k, v) => {
      n.attrs[k] = String(v);
    };
    n.append = (...kids) => {
      for (const k of kids) {
        k.parent = n;
        n.children.push(k);
      }
    };
    n.remove = () => n.parent?.children.splice(n.parent.children.indexOf(n), 1);
    n.addEventListener = (t, fn) => {
      n.listeners[t] = [...(n.listeners[t] ?? []), fn];
    };
    n.focus = () => {
      doc.activeElement = n;
    };
    n.closest = () => null;
    Object.defineProperty(n, "className", { set: (v) => set.add(v) });
    return n;
  };
  doc.createElement = node;
  doc.addEventListener = (t, fn) => {
    doc.listeners[t] = [...(doc.listeners[t] ?? []), fn];
  };
  doc.removeEventListener = (t, fn) => {
    doc.listeners[t] = (doc.listeners[t] ?? []).filter((f) => f !== fn);
  };
  doc.documentElement = node("html");
  doc.body = node("body");
  return doc;
}

/** Fire a keydown at the document, from the focused element unless `extra.target` says otherwise. */
function press(doc, name, extra = {}) {
  const e = { key: name, target: doc.activeElement, preventDefault() {}, stopPropagation() {} };
  for (const fn of [...(doc.listeners.keydown ?? [])]) fn({ ...e, ...extra });
}

function grid(ids, { noUrl = [] } = {}) {
  const tiles = ids.map((id) => ({ dataset: { image: id }, getAttribute: () => `title ${id}` }));
  for (const t of tiles)
    t.focus = () => {
      t.focused = true;
    };
  const picked = [];
  let sel = ids[1];
  const step = gridStepper({
    grid: { querySelectorAll: () => tiles },
    tiles: ".im-tile",
    attr: "image",
    current: () => sel,
    select: ([id]) => {
      sel = id;
      picked.push(id);
    },
    urlOf: (t) => (noUrl.includes(t.dataset.image) ? null : `/media/${t.dataset.image}.png`),
  });
  return { tiles, picked, step, sel: () => sel };
}

test("gridStepper walks grid order, selects like a click, skips unshowable tiles, no wrap", () => {
  const g = grid(["i-001", "i-002", "i-003", "i-004"], { noUrl: ["i-003"] });
  const next = g.step(1);
  assert.equal(next.url, "/media/i-004.png", "i-003 has no image to show: skipped");
  assert.equal(next.opener, g.tiles[3]);
  assert.equal(next.alt, "title i-004");
  assert.equal(g.step(1), null, "the last tile: no wrap");
  assert.equal(g.sel(), "i-004");
  assert.equal(g.step(-1).url, "/media/i-002.png");
  assert.equal(g.step(-1).url, "/media/i-001.png");
  assert.equal(g.step(-1), null, "the first tile: no wrap");
  assert.deepEqual(g.picked, ["i-004", "i-002", "i-001"]);
});

test("arrows in the open lightbox show the neighbour; Escape still closes onto its tile", async () => {
  const doc = fakeDoc();
  const loads = [];
  const load = (u) => {
    loads.push(u);
    return Promise.resolve(`blob:${u}`);
  };
  const g = grid(["i-001", "i-002", "i-003"]);
  const box = openLightbox("/media/i-002.png", { doc, load, step: g.step });
  const img = box.children[0];
  press(doc, "ArrowRight");
  await new Promise((r) => setImmediate(r));
  assert.equal(img.src, "blob:/media/i-003.png");
  assert.equal(img.alt, "title i-003");
  press(doc, "ArrowRight");
  assert.equal(loads.length, 2, "at the end ArrowRight does nothing");
  press(doc, "ArrowLeft");
  press(doc, "ArrowLeft");
  assert.deepEqual(g.picked, ["i-003", "i-002", "i-001"]);
  press(doc, "Escape");
  assert.equal(doc.body.children.length, 0, "Escape closes");
  assert.equal(g.tiles[0].focused, true, "focus goes to the last-viewed image's tile");
});

test("no step with a modifier held, with focus in a field, or without a step", () => {
  const doc = fakeDoc();
  const load = () => Promise.resolve("blob:x");
  const g = grid(["i-001", "i-002", "i-003"]);
  openLightbox("/media/i-002.png", { doc, load, step: g.step });
  for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"])
    press(doc, "ArrowRight", { [mod]: true });
  const field = { closest: (s) => (s.includes("textarea") ? field : null) };
  press(doc, "ArrowRight", { target: field });
  assert.deepEqual(g.picked, [], "nothing stepped");
  openLightbox("/media/i-002.png", { doc, load });
  press(doc, "ArrowRight");
  assert.deepEqual(g.picked, [], "a lightbox opened without a step never browses");
  closeLightbox();
});

test("wireLightbox browses only from inside stepFrom (a reference thumbnail does not)", () => {
  const doc = fakeDoc();
  const g = grid(["i-001", "i-002", "i-003"]);
  const scope = doc.createElement("section");
  const ref = doc.createElement("button");
  ref.dataset.full = "/media/ref.png";
  ref.closest = (s) => (s === "[data-full]" ? ref : null);
  const load = () => Promise.resolve("blob:x");
  wireLightbox(scope, { doc, load, stepFrom: ".g-preview", step: g.step });
  for (const fn of scope.listeners.click) fn({ target: ref, preventDefault() {} });
  assert.equal(doc.body.children.length, 1, "the reference opened full screen");
  press(doc, "ArrowRight");
  assert.deepEqual(g.picked, [], "it does not step the grid");
  closeLightbox();
});
