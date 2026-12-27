// A browser for the shell's sign-in script: pages in tabs, and the studio's real service worker
// (sprite-studio-assets/session-keeper.js) with its own memory. Only what those two use of a browser.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { renderShell, SHELL_PATHS } from "../sprite-studio-shell.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { ignoredStoreDeps, makeProject } from "./studio-testkit.mjs";

const KEEPER = readFileSync(
  new URL("../sprite-studio-assets/session-keeper.js", import.meta.url),
  "utf8",
);
const later = (fn) => setTimeout(fn, 0);

class MessageChannel {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = { onmessage: null };
    this.port1.postMessage = (data) => later(() => this.port2.onmessage?.({ data }));
    this.port2.postMessage = (data) => later(() => this.port1.onmessage?.({ data }));
  }
}

/** `delay` is how long the worker takes to be installed. `how`: "silent" never answers a message, "stuck"
 *  never gets installed and "none" is a browser without workers. */
export function fakeBrowser({ delay = 0, how } = {}) {
  const pages = new Map(); // client id -> { listeners }
  let onMessage;
  let n = 0;
  const windows = () =>
    [...pages].map(([id, page]) => ({
      id,
      type: "window",
      postMessage: (data, ports = []) => later(() => page.hear?.({ data, ports })),
    }));
  /** The browser ends an idle worker: the next message starts a new one with an empty memory. */
  const restart = () => {
    const self = {
      clients: { matchAll: async () => windows() },
      addEventListener(type, fn) {
        if (type === "message") onMessage = fn;
      },
      skipWaiting() {},
    };
    vm.runInNewContext(KEEPER, {
      self,
      MessageChannel,
      setTimeout: (fn, ms) => setTimeout(fn, ms / 2), // a busy computer needs over 50 ms for an answer
    });
  };
  restart();
  return {
    restart,
    /** The globals of one page load. `close()` is the page going: reload, move or tab closed. */
    page() {
      const id = `c${++n}`;
      const page = { hide: [], click: [] };
      pages.set(id, page);
      const active = {
        state: "activated",
        postMessage: (data, ports = []) =>
          how !== "silent" &&
          onMessage({ data, ports, source: { id, type: "window" }, waitUntil() {} }),
      };
      const serviceWorker = {
        register: () =>
          how === "stuck"
            ? new Promise(() => {})
            : new Promise((done) => setTimeout(done, delay, { active })),
        addEventListener(_type, fn) {
          page.hear = fn;
        },
        startMessages() {},
      };
      return {
        globals: {
          navigator: how === "none" ? {} : { serviceWorker },
          MessageChannel,
          setTimeout,
          crypto,
          addEventListener: (type, fn) =>
            (type === "pagehide" ? page.hide : type === "click" ? page.click : []).push(fn),
        },
        press: (event) => {
          for (const fn of page.click) fn(event);
        },
        close() {
          for (const fn of page.hide) fn();
          pages.delete(id);
        },
      };
    },
  };
}

const routeOf = (path) => Object.entries(SHELL_PATHS).find(([, p]) => p === path)?.[0];

/** The shell's inline session script for a route (the one that defines SS_READY). */
function sessionScript(route) {
  const html = renderShell({ route });
  const blocks = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const s = blocks.find((b) => b.includes("SS_READY"));
  assert.ok(s, `no session script on ${route}`);
  return s;
}

export const memStorage = () => {
  const m = new Map();
  return {
    all: () => JSON.stringify([...m]),
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
};

export const browser = fakeBrowser();
/** One page load in one tab: `storage` is the tab's sessionStorage; fetch goes to the host. `hurry`
 *  divides the page's time limits, and `meanwhile` runs before the page is signed in,
 *  and `late` stands in for the host's answer. */
export async function loadPage(
  href,
  storage,
  origin,
  { browser: its = browser, hurry = 1, meanwhile, late, ...given } = {},
) {
  const u = new URL(href);
  storage.page?.close();
  storage.page = its.page();
  const sandbox = {
    ...storage.page.globals,
    setTimeout: (fn, ms, ...args) => setTimeout(fn, ms / hurry, ...args),
    ...given,
    URLSearchParams,
    JSON,
    Number,
    String,
    Object,
    location: { hash: u.hash, search: u.search, pathname: u.pathname, origin },
    history: { replaceState: () => {} },
    sessionStorage: storage,
    fetch: (path, init = {}) =>
      late?.() ??
      fetch(`${origin}${path}`, { ...init, headers: { ...init.headers, Origin: origin } }),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sessionScript(routeOf(u.pathname)), sandbox);
  const { press } = storage.page;
  meanwhile?.(press);
  const ready = await sandbox.SS_READY;
  return {
    ready,
    press,
    drop: sandbox.SS_DROP_PAGE_KEY,
    linkToken: sandbox.SS_PAGE?.linkToken,
    pageKey: sandbox.SS_PAGE?.pageKey ?? null,
    generation: sandbox.SS_PAGE?.generation,
  };
}

export async function host({ generation = 1 } = {}) {
  const root = makeProject();
  writeFileSync(join(root, ".gitignore"), ".env\n");
  const opened = [];
  const app = await createStudioApp({
    root,
    generation,
    hostLinkId: "lnk_h1",
    storeDeps: ignoredStoreDeps,
    isAlive: () => true,
    opener: (u) => opened.push(u),
    login: null,
    osEnvSnapshot: {},
  });
  return { app, opened, origin: `http://127.0.0.1:${app.port}` };
}
