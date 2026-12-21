// The host worker's link registry and page fan-out. Links (one per playdreams process) register
// and long-poll for their own chat messages; open tabs hold an SSE stream for `ui`, `chat`,
// `approval`, `state-request`, `capture-request` and `host` events. The host worker is the only writer.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { roleOf as linkRole } from "./link-roles.mjs";

const LINK_ID_RE = /^lnk_[A-Za-z0-9_-]{1,64}$/;
const str = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : null);
export const isLinkId = (v) => typeof v === "string" && LINK_ID_RE.test(v);
export const isTabId = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const frameOf = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** createLinkHub({ now, onChange(links) }) — see the method list in the returned object. */
export function createLinkHub({ now = Date.now, onChange = () => {}, home = null, roleOf } = {}) {
  roleOf ??= (raw) => (home ? linkRole(home, raw) : null);
  const links = new Map(); // linkId → { info, queue, waiter }
  const streams = new Map(); // res → { tabId, openedAt }
  const focusedAt = new Map(); // tabId → tick of its last focus report
  let tick = 0;
  const stateWaiters = new Map();
  const captureWaiters = new Map(); // requestId → { tabId, done }
  // "jen" is fixed at register (the credential is checked once, then dropped); "orchestrator" can
  // begin after a link registered (Jen opened later), so it is re-read, at most once a second.
  let rolesAt = -Infinity;
  const refreshRoles = () => {
    if (now() - rolesAt < 1000) return;
    rolesAt = now();
    for (const l of links.values())
      if (l.info.role !== "jen") l.info.role = roleOf({ claudePid: l.info.claudePid });
  };
  const list = () => {
    refreshRoles();
    return [...links.values()].map((l) => ({ ...l.info }));
  };
  const changed = () => onChange(list());

  return {
    list,
    has: (id) => links.has(id),
    /**
     * register({ linkId, pid, claudePid, client, branch, startedAt, session, channel }) → the stored
     * summary. `claudePid` (the Claude Code process, stable across /clear) is kept only when it is a
     * positive integer.
     * `channel` is the link's own judgement that it can show channel pushes (switch on, Claude Code).
     */
    register(raw) {
      if (!isLinkId(raw?.linkId)) throw Object.assign(new Error("bad linkId"), { status: 400 });
      const prev = links.get(raw.linkId);
      const t = new Date(now()).toISOString();
      const info = {
        linkId: raw.linkId,
        pid: Number.isInteger(raw.pid) ? raw.pid : null,
        claudePid: Number.isSafeInteger(raw.claudePid) && raw.claudePid > 0 ? raw.claudePid : null,
        client: str(raw.client),
        branch: str(raw.branch),
        startedAt: str(raw.startedAt, 40),
        session: str(raw.session, 128),
        channel: raw.channel === true,
        role: roleOf(raw), // link-roles.mjs: from the host's own state, never the link's word
        registeredAt: prev?.info.registeredAt ?? t,
        lastSeen: t,
      };
      // Every register mints a fresh per-link secret, kept here in worker memory only (never in
      // `info`, so list() and every picker payload stay free of it). The route hands it back once.
      const secret = randomBytes(32).toString("hex");
      // Re-register in place: an open long-poll's waiter closes over this same record.
      if (prev) Object.assign(prev, { info, secret });
      else links.set(raw.linkId, { info, queue: [], waiter: null, secret });
      changed();
      return { ...info };
    },
    /** The link's current secret (the register route returns it once; tests seed with it). */
    secretOf: (id) => links.get(id)?.secret ?? null,
    /** Constant-time: does `presented` match the link's current secret? */
    secretOk(id, presented) {
      const s = links.get(id)?.secret;
      if (typeof s !== "string" || typeof presented !== "string") return false;
      const h = (v) => createHash("sha256").update(v).digest();
      return timingSafeEqual(h(presented), h(s));
    },
    unregister(id) {
      const l = links.get(id);
      if (!l) return;
      l.waiter?.([]);
      links.delete(id);
      changed();
    },
    /** Queue one message for `linkId`; false when no such link is registered. */
    deliver(linkId, message) {
      const l = links.get(linkId);
      if (!l) return false;
      l.queue.push(message);
      if (l.waiter) l.waiter(l.queue.splice(0));
      return true;
    },
    /** True while the link holds an open long-poll. */
    polling: (id) => Boolean(links.get(id)?.waiter),
    /** Drop queued, not yet delivered messages of `linkId` that match `pred` (a retarget). */
    withdraw(linkId, pred) {
      const l = links.get(linkId);
      if (l) l.queue = l.queue.filter((m) => !pred(m));
    },
    /** → { promise: messages[], cancel() }. One waiter per link; a newer poll releases the older. */
    poll(linkId, timeoutMs) {
      const l = links.get(linkId);
      if (!l) return { promise: Promise.resolve(null), cancel() {} };
      l.info.lastSeen = new Date(now()).toISOString();
      if (l.queue.length) return { promise: Promise.resolve(l.queue.splice(0)), cancel() {} };
      l.waiter?.([]);
      let timer;
      const promise = new Promise((resolve) => {
        const done = (msgs) => {
          clearTimeout(timer);
          if (l.waiter === done) l.waiter = null;
          resolve(msgs);
        };
        l.waiter = done;
        timer = setTimeout(() => done([]), timeoutMs);
      });
      return {
        promise,
        cancel: () => l.waiter?.([]),
      };
    },
    /**
     * An open /api/live stream, for tab `tabId` when the page named one, showing studio page
     * `page` (a tab id: "keys" makes the UI tools refuse it). → remove().
     */
    addStream(res, tabId = null, page = null) {
      const p = typeof page === "string" && /^[a-z]{1,16}$/.test(page) ? page : null;
      streams.set(res, { tabId: isTabId(tabId) ? tabId : null, page: p, openedAt: ++tick });
      return () => streams.delete(res);
    },
    broadcast(event, data) {
      const frame = frameOf(event, data);
      for (const res of streams.keys()) res.write(frame);
    },
    /** Write one event to the streams of one tab only; → how many streams got it. */
    sendTo(tabId, event, data) {
      const frame = frameOf(event, data);
      let n = 0;
      for (const [res, s] of streams)
        if (s.tabId === tabId) {
          res.write(frame);
          n++;
        }
      return n;
    },
    hasTab: (tabId) => [...streams.values()].some((s) => s.tabId === tabId),
    /** The studio page a tab reported it shows, or null. */
    tabPage: (tabId) => [...streams.values()].find((s) => s.tabId === tabId)?.page ?? null,
    /** The page's focus report. Only the latest focus matters, so a blur is never reported. */
    focus(tabId) {
      if (!isTabId(tabId)) return false;
      focusedAt.set(tabId, ++tick);
      return true;
    },
    /** The most recently focused tab with an open stream, else the newest named stream's tab. */
    focusedTab() {
      let best = null;
      const rank = (s) => [focusedAt.get(s.tabId) ?? -1, s.openedAt];
      for (const s of streams.values()) {
        if (!s.tabId) continue;
        const [f, o] = rank(s);
        const [bf, bo] = best ? rank(best) : [-2, -1];
        if (f > bf || (f === bf && o > bo)) best = s;
      }
      return best?.tabId ?? null;
    },
    streamCount: () => streams.size,
    /**
     * Ask one tab for its state (`tabId`, else the focused tab); resolves with the page's answer,
     * or `{ tabs: [] }`. Only when no stream holds that tab is the request broadcast (the page
     * still filters on its tabId).
     */
    requestState(tabId, timeoutMs = 2000) {
      if (!streams.size) return Promise.resolve({ tabs: [] });
      const target = tabId ?? this.focusedTab();
      const requestId = `sr_${randomBytes(6).toString("hex")}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          stateWaiters.delete(requestId);
          resolve({ tabs: [], timedOut: true });
        }, timeoutMs);
        stateWaiters.set(requestId, (answer) => {
          clearTimeout(timer);
          stateWaiters.delete(requestId);
          resolve({ tabs: [answer] });
        });
        const ask = { requestId, tabId: target };
        if (!target || !this.sendTo(target, "state-request", ask))
          this.broadcast("state-request", ask);
      });
    },
    /** The page's POST /api/state body; true when it answered a pending request. */
    resolveState(answer) {
      const w = stateWaiters.get(answer?.requestId);
      if (!w) return false;
      w(answer);
      return true;
    },
    /**
     * Ask ONE named tab to compose a capture (studio_screenshot, art_test_play): a `capture-request`
     * { requestId, tabId, ...payload } to that tab only, never a broadcast. Resolves with the page's
     * POST /api/capture answer, `{ noTab: true }` when no stream holds the tab, or `{ timedOut: true }`.
     */
    requestCapture(tabId, payload, timeoutMs = 15000) {
      if (!isTabId(tabId) || !this.hasTab(tabId)) return Promise.resolve({ noTab: true });
      const requestId = `cr_${randomBytes(8).toString("hex")}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          captureWaiters.delete(requestId);
          resolve({ timedOut: true });
        }, timeoutMs);
        captureWaiters.set(requestId, {
          tabId,
          done: (answer) => {
            clearTimeout(timer);
            captureWaiters.delete(requestId);
            resolve(answer);
          },
        });
        this.sendTo(tabId, "capture-request", { ...payload, requestId, tabId });
      });
    },
    /** The page's POST /api/capture body; true only when it answers a pending request of that tab. */
    resolveCapture(answer) {
      const w = captureWaiters.get(answer?.requestId);
      if (!w || w.tabId !== answer.tabId) return false;
      w.done(answer);
      return true;
    },
    close() {
      for (const w of captureWaiters.values()) w.done({ closed: true });
      for (const l of links.values()) l.waiter?.([]);
      for (const res of streams.keys()) res.end();
      streams.clear();
      for (const w of stateWaiters.values()) w({ closed: true });
    },
  };
}
