// The studio host lifecycle for one playdreams process: take the host lock (studio-host-lock.mjs)
// FIRST, then either run the host worker (which mints the session token and binds) and write
// host.json once it listens, or attach to the lock holder as a link and write nothing. A crashed
// worker is restarted on the same nonce and port; a link whose host vanished takes the lock again.
// The stdio front never waits on any of this.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHARED_STUDIO, studioRunRoot } from "../sprite-studio-paths.mjs";
import { createLinkClient, newLinkKey, readLinkToken } from "./link-client.mjs";
import { linkInfoOf } from "./link-info.mjs";
import { watchPaid } from "./studio-drain.mjs";
import {
  acquireHostLock,
  attachToHost,
  homePaths,
  hostUrl,
  newLinkId,
  nodeFs,
  readHostFile,
  removeHostFile,
  removeLegacyHostFiles,
  writeHostFile,
} from "./studio-host.mjs";
import { startStudioWorker } from "./studio-worker.mjs";

export { readBranch } from "./link-info.mjs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function harnessVersion(root) {
  try {
    const v = JSON.parse(readFileSync(join(root, ".playdreams", "harness-version.json"), "utf8"));
    return typeof v?.version === "string" ? v.version : null;
  } catch {
    return null;
  }
}

/**
 * createStudioRuntime(opts) → { start(), stop(), status(), chat(op, body), action(name, args,
 * meta), refresh(), worker(), draining() }. opts: { root, shared, linkId, pid, getClient, env, fs,
 * net, spawnWorker, fetchImpl, pollTimeoutMs, attachWaitMs, intervalMs, onChat(messages), logStream,
 * maxRestarts, now, paidWait (watchPaid's limits) }. `status().generation` is the host's nonce.
 */
export function createStudioRuntime(o) {
  const { root, getClient = () => null, env = process.env, fs = nodeFs, net } = o;
  const { spawnWorker = startStudioWorker, fetchImpl = fetch, now = Date.now } = o;
  const { onChat = () => {}, maxRestarts = 5, logStream, getChannel = () => false } = o;
  const home = studioRunRoot(root, { shared: o.shared ?? SHARED_STUDIO });
  const dir = homePaths(home).dir;
  const token = () => readLinkToken(home, { shared: false });
  const linkId = o.linkId ?? newLinkId();
  // This process's link key: one for its whole life, so it can re-register after any takeover.
  const linkKey = newLinkKey();
  const pid = o.pid ?? process.pid;
  const startedAt = new Date(now()).toISOString();
  const st = { role: "starting", generation: null, port: null, links: [], restarts: 0 };
  let worker = null;
  let paid = null; // what the worker is paying for right now (studio-drain.mjs)
  let client = null;
  let joining = null; // the link client whose registration is in flight
  let [lock, stopping, settling] = [null, false, null];

  const linkInfo = linkInfoOf({ linkId, pid, root, startedAt, env, getClient, getChannel });

  // host: { port, nonce }; tok: the session token the lock holder minted.
  async function connect(host, role, tok) {
    const sent = linkInfo();
    const c = createLinkClient({
      port: host.port,
      token: tok,
      generation: host.nonce,
      link: sent,
      key: linkKey,
      fetchImpl,
      pollTimeoutMs: o.pollTimeoutMs,
    });
    joining = c;
    try {
      let r = await c.register();
      // `initialize` may have landed while the first register was in flight.
      const fresh = linkInfo();
      if (fresh.client !== sent.client || fresh.channel !== sent.channel)
        r = await c.register(fresh);
      if (stopping) {
        c.stop();
        return true;
      }
      st.links = r.links ?? [];
    } catch {
      c.stop();
      return false;
    } finally {
      if (joining === c) joining = null;
    }
    client = c;
    Object.assign(st, { role, generation: host.nonce, port: host.port });
    c.run({
      onMessages: onChat,
      onLinks: (links) => {
        st.links = links;
      },
      onLost: () => lost(c),
    });
    return true;
  }

  function lost(c) {
    if (stopping || client !== c) return;
    client = null;
    // The host's own link drops while its worker restarts; the worker lifecycle reconnects it.
    if (st.role === "host") return;
    st.role = "starting";
    resettle();
  }

  function launchWorker(nonce, preferredPort) {
    if (stopping) return Promise.resolve(null); // stop() ended what ran; a new worker would outlive it
    return new Promise((done) => {
      // The worker serves the studio home, whichever checkout launched it (and if that one goes).
      const data = { root: home, generation: nonce, hostLinkId: linkId, preferredPort };
      if (o.osEnvSnapshot) data.osEnvSnapshot = o.osEnvSnapshot; // Keys page pick-up
      const w = spawnWorker(data, { logStream });
      worker = w;
      paid = watchPaid(w, { log: logStream, ...o.paidWait });
      let settled = false;
      const finish = (port) => {
        if (!settled) {
          settled = true;
          done(port);
        }
      };
      w.on("message", (m) => {
        if (m?.type === "listening") finish(m.port);
        else if (m?.type === "failed") {
          st.error = typeof m.code === "string" ? m.code : "ERROR"; // pd_status names why
          finish(null);
          // The thread stays up after a failed start and would keep this process alive.
          Promise.resolve(w.terminate()).catch(() => {});
        } else if (m?.type === "links") st.links = m.links;
        else if (m?.type === "env-changed") {
          // A Keys save: apply the same diff here (names only crossed), then let the save answer.
          try {
            o.onEnvChanged?.(m.keys);
          } catch {}
          w.postMessage?.({ type: "env-ack", id: m.id });
        }
      });
      w.on("error", () => {});
      w.on("exit", () => {
        if (!settled) return finish(null);
        if (worker === w) crashed();
      });
    });
  }

  async function publish(port) {
    const record = {
      nonce: lock.nonce,
      url: hostUrl(port),
      port,
      pid: process.pid, // the lock holder's real process (attachers check it is alive)
      startedAt,
      hostLinkId: linkId,
      harnessVersion: harnessVersion(root),
    };
    await writeHostFile(dir, record, fs);
    return record;
  }

  // Give the lock up: host.json first (only while it is ours), then the port.
  async function dropLock() {
    const l = lock;
    lock = null;
    if (!l) return;
    await removeHostFile(dir, l.nonce, fs).catch(() => {});
    await l.release();
  }

  async function becomeHost(held) {
    lock = held;
    // The previous host's port while its record is still there, else 0 (the OS picks).
    const preferred = st.port ?? (await readHostFile(dir, fs))?.port ?? 0;
    const port = await launchWorker(held.nonce, preferred);
    if (stopping) return dropLock().then(() => true);
    if (!port) {
      worker = null;
      await dropLock();
      Object.assign(st, { role: "standalone", generation: null, port: null });
      return true;
    }
    delete st.error;
    await removeLegacyHostFiles(dir, fs);
    if (stopping) return dropLock().then(() => true);
    const host = await publish(port);
    if (stopping) return removeHostFile(dir, held.nonce, fs).then(() => true);
    // The role flips with the own-link registration, so a host that reports itself has a client.
    if (!(await connect(host, "host", token())))
      Object.assign(st, { role: "host", generation: held.nonce, port });
    return true;
  }

  async function crashed() {
    worker = null;
    if (stopping || st.role !== "host" || !lock) return;
    st.restarts++;
    client?.stop();
    client = null;
    if (st.restarts > maxRestarts) {
      await dropLock();
      Object.assign(st, { role: "standalone", port: null });
      return;
    }
    const port = await launchWorker(lock.nonce, st.port);
    if (stopping) return;
    if (!port) {
      await dropLock();
      st.role = "starting";
      return resettle();
    }
    const host = await publish(port);
    st.port = port;
    await connect(host, "host", token());
  }

  async function settle() {
    while (!stopping) {
      let r;
      try {
        r = await acquireHostLock(home, { net });
      } catch (e) {
        // Another program holds the lock port, or another harness version runs the Studio.
        Object.assign(st, { role: "standalone", port: null, error: e?.code ?? "ERROR" });
        return;
      }
      if (stopping) return r.held ? r.release() : undefined;
      if (r.held) {
        if (await becomeHost(r)) return;
      } else {
        // Once stopping, the wait for the holder's host.json is over at its next look.
        const clock = () => (stopping ? Number.POSITIVE_INFINITY : now());
        const opts = { net, waitMs: o.attachWaitMs, now: clock };
        const a = await attachToHost(home, r.holder, opts).catch(() => null);
        if (a?.lock) {
          if (stopping) return a.lock.release();
          if (await becomeHost(a.lock)) return;
        } else if (a && (await connect(a, "attached", a.token))) return;
      }
      await delay(o.intervalMs ?? 250);
    }
  }

  function resettle() {
    if (stopping) return settling;
    settling = (settling ?? Promise.resolve()).then(settle, settle);
    return settling;
  }

  // A host whose own link is down (worker restarting, register raced) reconnects on demand.
  async function ensureClient() {
    if (!client && st.role === "host" && st.port && lock)
      await connect({ port: st.port, nonce: lock.nonce }, "host", token());
    if (!client)
      throw Object.assign(new Error("the studio host is not reachable yet"), { code: "NO_HOST" });
    return client;
  }

  return {
    start: () => resettle(),
    status: () => ({ ...st, links: st.links.map((l) => ({ ...l })), linkId }),
    worker: () => worker,
    draining: () => paid?.draining() ?? false, // stop() waits for a paid call (PAID_WAIT_MS)
    /** A chat call to the host as this link (read, touch, reply, ask). */
    chat: async (op, body) => (await ensureClient()).chat(op, body),
    /** A studio/art tool call, run by the host worker's action registry (via "mcp"). */
    action: async (name, args, meta) => (await ensureClient()).action(name, args, meta),
    /** Re-register this link (its client name or channel state changed). Never throws. */
    async refresh() {
      const c = client;
      if (!c) return false;
      try {
        st.links = (await c.register(linkInfo())).links ?? st.links;
        return true;
      } catch {
        return false;
      }
    },
    async stop() {
      stopping = true;
      joining?.stop();
      client?.stop();
      client = null;
      if (worker) await paid.drain(); // the lock stays ours meanwhile: no second host starts
      const w = worker;
      worker = null;
      await w?.terminate();
      await dropLock();
    },
  };
}
