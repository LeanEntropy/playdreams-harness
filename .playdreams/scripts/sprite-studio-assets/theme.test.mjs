// The Studio theme: light by default, the viewer's choice remembered across sessions. The studio's
// port changes between launches and localStorage is keyed by origin (port included), so the choice
// also rides in a cookie, which the shell reads to render the remembered theme with no flash.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderShell, themeOf } from "../sprite-studio-shell.mjs";
import { persistTheme, savedTheme } from "./theme.js";

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};
const throwing = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
};

test("nothing saved: light; junk or a throwing storage: light", () => {
  assert.equal(savedTheme({ cookie: "" }, memStore()), "light");
  assert.equal(savedTheme({ cookie: "ss_theme=purple" }, memStore()), "light");
  assert.equal(savedTheme({ cookie: "" }, throwing), "light");
});

test("a saved choice survives a new origin (new port): the cookie carries it", () => {
  const doc = { cookie: "" };
  persistTheme("dark", doc, memStore());
  assert.match(doc.cookie, /^ss_theme=dark; /);
  assert.match(doc.cookie, /Max-Age=\d+/, "persistent, not a session cookie");
  assert.match(doc.cookie, /Path=\//);
  // The next launch: a fresh, empty localStorage (another port), the browser's cookie jar.
  assert.equal(savedTheme({ cookie: "other=1; ss_theme=dark" }, memStore()), "dark");
  assert.equal(savedTheme({ cookie: "ss_theme=light" }, memStore()), "light");
});

test("localStorage still answers when no cookie is set, and a throwing storage never breaks persist", () => {
  const store = memStore();
  store.setItem("ss.theme", "dark");
  assert.equal(savedTheme({ cookie: "" }, store), "dark");
  const doc = { cookie: "" };
  assert.doesNotThrow(() => persistTheme("light", doc, throwing));
  assert.match(doc.cookie, /^ss_theme=light; /);
});

test("the shell renders light by default and the cookie's dark when remembered", () => {
  assert.equal(themeOf(undefined), "light");
  assert.equal(themeOf("ss_theme=dark"), "dark");
  assert.equal(themeOf("a=1; ss_theme=dark; b=2"), "dark");
  assert.equal(themeOf("ss_theme=darkish"), "light");
  const light = renderShell({ route: "gallery" });
  assert.match(light, /<body class="sprite-studio" data-theme="light">/);
  assert.match(light, /class="tt-opt tt-light on"/);
  assert.match(light, /class="tt-opt tt-dark"/);
  const dark = renderShell({ route: "gallery", theme: "dark" });
  assert.match(dark, /<body class="sprite-studio">/);
  assert.match(dark, /class="tt-opt tt-dark on"/);
  assert.match(dark, /class="tt-opt tt-light"/);
});

test("small grey text reaches 4.5 to 1 on every surface, in both themes", () => {
  const css = readFileSync(new URL("./sprite-studio-dark.css", import.meta.url), "utf8");
  const light = css.indexOf('body.sprite-studio[data-theme="light"]{');
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const [theme, block] of [
    ["dark", css.slice(0, light)],
    ["light", css.slice(light)],
  ]) {
    const token = (name) => luminance(new RegExp(`--${name}:(#[0-9A-F]{6})`).exec(block)[1]);
    for (const surface of ["bg", "surface", "panel", "paper", "raise", "clay-tint"]) {
      const [a, b] = [token("dim"), token(surface)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      assert.ok(ratio >= 4.5, `${theme} --dim on --${surface}: ${ratio.toFixed(2)}`);
    }
  }
});
