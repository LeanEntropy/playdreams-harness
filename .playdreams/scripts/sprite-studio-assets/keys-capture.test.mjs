// The Keys page's capture side (Keys plan 4.4, G6): a tab capture blanks every data-pd-secret node
// in place (masked text with its tail, full paths, typed inputs) and keeps the layout; the chat's
// secret-shape guard keeps the draft and resends only once warned.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CAPTURE_STRIP, scrubClone } from "./studio-capture-core.js";
import { createSecretGate } from "./studio-chat-secret.js";

const CANARY = "pdcanary_page_44d1";

// A cloned document as the browser makes it: attributes copy, a typed `value` property does not.
function fakeClone(nodes) {
  const live = [...nodes];
  const matches = (n, sel) =>
    sel.split(",").some((part) => {
      const p = part.trim();
      if (p === "[data-pd-secret]") return n.attrs["data-pd-secret"] !== undefined;
      if (p === 'input[type="password"]') return n.tag === "input" && n.attrs.type === "password";
      if (p === ".sc-panel") return n.cls === "sc-panel";
      if (p === "script") return n.tag === "script";
      return false;
    });
  const el = (n) => ({
    get tagName() {
      return n.tag.toUpperCase();
    },
    get attributes() {
      return Object.keys(n.attrs).map((name) => ({ name }));
    },
    removeAttribute: (k) => delete n.attrs[k],
    set value(v) {
      n.value = v;
    },
    set textContent(v) {
      n.text = v;
    },
    remove: () => live.splice(live.indexOf(n), 1),
  });
  return {
    querySelectorAll: (sel) => live.filter((n) => matches(n, sel)).map(el),
    serialize: () =>
      live
        .map(
          (n) =>
            `<${n.tag} ${Object.entries(n.attrs)
              .map(([k, v]) => `${k}="${v}"`)
              .join(" ")}>${n.text ?? ""}${n.value ?? ""}`,
        )
        .join(""),
  };
}

test("a tab capture blanks every secret node in place: no canary, tail or path; layout kept", () => {
  assert.match(CAPTURE_STRIP, /\[data-pd-secret\]/);
  const typed = { tag: "input", attrs: { type: "password", "data-pd-secret": "" }, value: CANARY };
  const marked = { tag: "input", attrs: { type: "text", "data-pd-secret": "", "data-x": CANARY } };
  const masked = {
    tag: "code",
    attrs: { class: "st-env-val", "data-pd-secret": "" },
    text: `********${CANARY.slice(-4)}`,
  };
  const path = {
    tag: "code",
    attrs: { "data-pd-secret": "", title: CANARY },
    text: `C:/${CANARY}/godot.exe`,
  };
  const clone = fakeClone([
    { tag: "div", attrs: {} },
    typed,
    marked,
    masked,
    path,
    { tag: "script", attrs: {} },
  ]);
  scrubClone(clone);
  const out = clone.serialize();
  assert.ok(!out.includes(CANARY) && !out.includes(CANARY.slice(-4)), "no canary or tail");
  assert.equal(
    out,
    '<div ><input type="password" data-pd-secret=""><input type="text" data-pd-secret=""><code class="st-env-val" data-pd-secret="">••••<code data-pd-secret="">••••',
  );
});

test("the chat guard: a refused draft is acked once, and only that text resends", () => {
  const g = createSecretGate();
  const text = "my key is sk-abcdefghijklmnopqrstuv";
  assert.deepEqual(g.body(text, { text }), { text });
  assert.equal(g.refused({ code: "BAD_CHAT" }, text), false);
  assert.equal(g.refused({ code: "SECRET_SHAPE" }, text), true);
  assert.deepEqual(g.body(text, { text }), { text, secretOk: true });
  assert.deepEqual(g.body("other", { text: "other" }), { text: "other" });
  g.sent(text);
  assert.deepEqual(g.body(text, { text }), { text }, "the ack is used once");
});
