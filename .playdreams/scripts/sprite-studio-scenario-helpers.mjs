// The in-page helper installed before a phase's steps run: `window.ss`. Split out of
// sprite-studio-scenarios.mjs to keep each file under the 300-line cap; the two are one unit.
// Serialized to the browser with toString, so this is real, linted code — not a template string.

/** Installed in the page before a phase's steps: `window.ss`. */
export function installHelpers() {
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.ss = {
    $,
    sleep,
    async until(f, ms = 10000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (f()) return true;
        await sleep(50);
      }
      return false;
    },
    pick(ns) {
      for (const n of ns) $(`#strip [data-index="${n}"]`).click();
    },
    seqTool(pos, sel) {
      $(`#seq [data-pos="${pos}"] ${sel}`).click();
    },
    orderText: () =>
      [...document.querySelectorAll("#seq [data-pos] b")].map((b) => b.textContent).join(),
    setRange(id, v) {
      const r = $(`#${id}`);
      r.value = String(v);
      r.dispatchEvent(new Event("input", { bubbles: true }));
    },
  };
}
