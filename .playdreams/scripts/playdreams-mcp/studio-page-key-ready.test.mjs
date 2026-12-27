// A page says it is ready (SS_READY) only once the studio's service worker has its keys. Without that
// answer it still works, for a short wait, and says that it cannot be left.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeBrowser, host, loadPage, memStorage } from "./studio-browser-testkit.mjs";

test("a page is ready only once the worker has its keys, so it can be left at once", async () => {
  const { app, opened, origin } = await host();
  try {
    for (let i = 0; i < 20; i++) {
      const slow = fakeBrowser({ delay: 20 }); // a worker that is still being installed
      const tab = memStorage();
      await app.invoke("studio_open", {}, { via: "mcp" });
      assert.equal((await loadPage(opened.at(-1), tab, origin, { browser: slow })).ready.ok, true);
      const next = await loadPage(`${origin}/art-studio/keys`, tab, origin, { browser: slow });
      assert.deepEqual([next.ready.ok, next.pageKey === app.ctx.pageKey], [true, true]);
    }
  } finally {
    await app.close();
  }
});

test("a worker that never answers, or no worker at all: the page works, says so, and does not hang", async () => {
  const { app, opened, origin } = await host();
  try {
    for (const how of ["silent", "stuck", "none"]) {
      const broken = fakeBrowser({ how });
      const tab = memStorage();
      await app.invoke("studio_open", {}, { via: "mcp" });
      const first = await loadPage(opened.at(-1), tab, origin, { browser: broken, hurry: 100 });
      assert.deepEqual([first.ready.ok, first.linkToken === app.ctx.token], [true, true], how);
      assert.match(first.ready.warning, /signed in on this page only/, how);
      const next = await loadPage(`${origin}/art-studio/keys`, tab, origin, {
        browser: broken,
        hurry: 100,
      });
      assert.deepEqual([next.ready.ok, next.ready.code], [false, "NO_SESSION"], how);
      assert.match(
        next.ready.error,
        /did not give this tab its sign-in back.*open the studio/,
        how,
      );
      assert.equal(tab.all().includes(app.ctx.token), false, "still only in memory");
    }
  } finally {
    await app.close();
  }
});

/** The page's click listeners in the browser's order: the sign-in script's on the window first, then
 *  those of the real studio-ui.js on the document, then the link itself. */
async function clickable(u, storage, went) {
  const heard = [];
  Object.assign(globalThis, {
    sessionStorage: storage,
    matchMedia: () => ({ matches: false }),
    location: { pathname: u.pathname, search: "", assign: (to) => went.push(`studio-ui ${to}`) },
    document: { addEventListener: (type, fn) => type === "click" && heard.push(fn) },
  });
  await import(`../sprite-studio-assets/studio-ui.js?ready=${Math.random()}`);
  assert.equal(heard.length, 1, "studio-ui.js listens for clicks on the menu");
  return (press, over = {}) => {
    const link = {
      ...{ origin: u.origin, href: `${u.origin}/art-studio/keys`, target: "" },
      dataset: { action: "studio_navigate", tab: "keys" },
      click: () => dispatch({}),
    };
    const dispatch = (more) => {
      let [stopped, prevented] = [false, false];
      const event = {
        ...{ button: 0, target: { closest: () => link } },
        preventDefault: () => (prevented = true),
        stopImmediatePropagation: () => (stopped = true),
        ...more,
      };
      press(event);
      if (!stopped) for (const fn of heard) fn(event);
      if (!prevented) went.push(`browser ${link.href}`);
    };
    dispatch(over);
  };
}

test("a menu link clicked before the page is signed in is followed right after, once", async () => {
  const { app, opened, origin } = await host();
  try {
    const reply = (body) => async () => ({ ok: false, json: async () => body });
    for (const [how, follows, late] of [
      [undefined, ["studio-ui /art-studio/keys"]],
      ["silent", []], // the page says that leaving it signs the tab out
      ["refused", [], reply({ ok: false, code: "ALREADY_USED", error: "used" })],
      ["no answer", [], () => Promise.reject(new Error("timed out"))],
    ]) {
      await app.invoke("studio_open", {}, { via: "mcp" });
      const went = [];
      const tab = memStorage();
      const click = await clickable(new URL(opened.at(-1)), tab, went);
      const page = await loadPage(opened.at(-1), tab, origin, {
        browser: fakeBrowser({ delay: 20, how }),
        ...{ hurry: how ? 100 : 1, late },
        meanwhile(press) {
          click(press);
          click(press);
          assert.deepEqual(went, [], "nothing leaves the page yet");
        },
      });
      assert.equal(page.ready.ok, !late, how);
      if (how === "no answer") assert.match(page.ready.error, /did not answer: ask Claude to open/);
      await new Promise((r) => setTimeout(r, 1));
      assert.deepEqual(went, follows, how);
      if (how) click(page.press);
      assert.deepEqual(went, ["studio-ui /art-studio/keys"], "a later click works as always");
    }
  } finally {
    await app.close();
  }
});

test("a reload before the sign-in ends says what happened and what to do", async () => {
  const { app, opened, origin } = await host();
  try {
    await app.invoke("studio_open", {}, { via: "mcp" });
    const tab = memStorage();
    const late = () => Promise.reject(new Error("the reload cancelled it"));
    await loadPage(opened.at(-1), tab, origin, { browser: fakeBrowser(), late });
    const slow = fakeBrowser();
    const next = await loadPage(`${origin}/art-studio/gallery`, tab, origin, { browser: slow });
    assert.equal(next.ready.code, "NO_SESSION");
    assert.match(next.ready.error, /before it had signed in.*ask Claude to open the studio again/);
    const later = await loadPage(`${origin}/art-studio/gallery`, tab, origin, { browser: slow });
    assert.match(later.ready.error, /no studio session/, "said once, on that page");
  } finally {
    await app.close();
  }
});

test("one page load waits for a silent worker only once", async () => {
  const { app, opened, origin } = await host();
  try {
    const tab = memStorage();
    const [waits, silent] = [[], fakeBrowser({ how: "silent" })];
    const given = {
      browser: silent,
      setTimeout: (fn, ms) => {
        waits.push(ms);
        return setTimeout(fn, ms / 100);
      },
    };
    await app.invoke("studio_open", {}, { via: "mcp" });
    await loadPage(opened.at(-1), tab, origin, given);
    assert.deepEqual(waits.splice(0), [4000]);
    await loadPage(`${origin}/art-studio/keys`, tab, origin, given);
    assert.deepEqual(waits, [4000]);
  } finally {
    await app.close();
  }
});
