// Strict single-instance Studio host (plan "worktree-aware gallery" section 12). The lock is an
// exclusive bind of a loopback TCP port derived from the realpath of the studio dir, held open for
// the life of the holder process. The OS frees it when the process exits or crashes, on Windows,
// Linux and macOS alike: no PID file, no generation counter, no stale-owner judgement. Each connect
// to the lock port is answered with `{ protocol, key, id }` (id = holderId(nonce), never the nonce)
// and closed. A launch that does not get the lock writes nothing: it accepts the holder's host.json
// only when its nonce hashes to that id and its pid is alive, and returns the session token only
// after the HTTP endpoint proved it is the holder (studio-host-proof.mjs).
import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import nodeNet from "node:net";
import { basename, dirname, join } from "node:path";
import { HOST_PROTOCOL, pidAlive } from "../lib/studio-host-live.mjs";
import { holderId, verifyHolder } from "./studio-host-proof.mjs";
import { homePaths } from "./studio-paths.mjs";

export const PROTOCOL = HOST_PROTOCOL;
export const PORT_BASE = 20000;
export const PORT_SPAN = 12000; // 20000-31999: below every OS ephemeral range
const PROBE_TIMEOUT_MS = 1000;
const MAX_ANSWER = 4096;
const LOCK_ATTEMPTS = 5;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export class HostLockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HostLockError";
    this.code = code;
  }
}

/** The realpath of `<home>/.playdreams/var/state/studio/`, also when it does not exist yet. */
export function hostLockKey(home, { fs = nodeFs } = {}) {
  const real = fs.realpathSync.native ?? fs.realpathSync;
  let p = homePaths(home).dir;
  const tail = [];
  for (;;) {
    try {
      return join(real(p), ...tail);
    } catch {
      const up = dirname(p);
      if (up === p) return join(p, ...tail);
      tail.unshift(basename(p));
      p = up;
    }
  }
}

/** 20000 + sha256(key) mod 12000, unless `<studio dir>/lock-port` names a port (read-only here). */
export function hostLockPort(key, { fs = nodeFs } = {}) {
  try {
    const n = Number(fs.readFileSync(join(key, "lock-port"), "utf8").trim());
    if (Number.isInteger(n) && n >= 1024 && n <= 65535) return n;
  } catch {}
  const h = BigInt(`0x${createHash("sha256").update(key).digest("hex")}`);
  return PORT_BASE + Number(h % BigInt(PORT_SPAN));
}

const foreign = (port, key, why) =>
  new HostLockError(
    "LOCK_PORT_FOREIGN",
    `the Studio lock port ${port} is held by something that is not this project's Studio (${why}). ` +
      `Stop it, or write a free port number (1024-65535) to ${join(key, "lock-port")}.`,
  );

/**
 * Ask whoever holds `port` who it is. → { state: "none" } (nothing listens), { state: "answer",
 * holder } or { state: "foreign", why }.
 */
export function probePort(port, { net = nodeNet, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const sock = net.connect({ host: "127.0.0.1", port });
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const parse = () => {
      try {
        const v = JSON.parse(buf.split("\n")[0]);
        const ok = v && typeof v.key === "string" && typeof v.id === "string";
        return ok
          ? { state: "answer", holder: v }
          : { state: "foreign", why: "a non-Studio answer" };
      } catch {
        return { state: "foreign", why: "a non-Studio answer" };
      }
    };
    const timer = setTimeout(() => finish({ state: "foreign", why: "no answer" }), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("data", (c) => {
      buf += c;
      if (buf.includes("\n") || buf.length > MAX_ANSWER) finish(parse());
    });
    sock.on("end", () => finish(parse()));
    sock.on("error", (e) =>
      finish(e?.code === "ECONNREFUSED" ? { state: "none" } : { state: "foreign", why: e?.code }),
    );
  });
}

function bind(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.removeListener("error", reject);
      server.on("error", () => {});
      resolve();
    });
  });
}

/**
 * The FIRST call of a launching host. → { held: true, nonce, key, port, release() } with the lock
 * port bound and kept open; { held: false, holder } when this key's Studio holds it. Throws
 * HostLockError LOCK_PORT_FOREIGN (the occupant is not this key's Studio) or PROTOCOL_MISMATCH.
 * Writes nothing in either case.
 */
export async function acquireHostLock(home, { net = nodeNet, fs = nodeFs, timeoutMs } = {}) {
  const key = hostLockKey(home, { fs });
  const port = hostLockPort(key, { fs });
  let silent = "the port is busy but nothing answers";
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    const nonce = randomBytes(16).toString("hex");
    const answer = `${JSON.stringify({ protocol: PROTOCOL, key, id: holderId(nonce) })}\n`;
    const server = net.createServer((sock) => {
      sock.on("error", () => {});
      sock.end(answer);
    });
    try {
      await bind(server, port);
    } catch (e) {
      if (e?.code === "EACCES") throw foreign(port, key, "the OS refused the port");
      if (e?.code !== "EADDRINUSE") throw e;
      const r = await probePort(port, { net, timeoutMs });
      if (r.state === "none") continue; // the holder just exited: bind again
      // A real holder on a loaded box can miss one probe window; a silent port is foreign only
      // after every attempt timed out (bounded: LOCK_ATTEMPTS x timeoutMs).
      if (r.state === "foreign" && r.why === "no answer") {
        silent = r.why;
        continue;
      }
      if (r.state === "foreign") throw foreign(port, key, r.why);
      if (r.holder.key !== key) throw foreign(port, key, `the Studio of ${r.holder.key}`);
      if (r.holder.protocol !== PROTOCOL)
        throw new HostLockError(
          "PROTOCOL_MISMATCH",
          `a Studio of another harness version (protocol ${r.holder.protocol}, this is ${PROTOCOL}) holds port ${port}: stop it and start again`,
        );
      return { held: false, holder: r.holder };
    }
    server.unref(); // the lock never keeps a process alive on its own
    let released = null;
    const release = () => {
      released ??= new Promise((r) => server.close(() => r()));
      return released;
    };
    return { held: true, nonce, key, port, release };
  }
  throw foreign(port, key, silent);
}

/** The current holder for `home`, or null when nothing (or something foreign) holds the port. */
export async function probeHostLock(home, { net = nodeNet, fs = nodeFs, timeoutMs } = {}) {
  const key = hostLockKey(home, { fs });
  const r = await probePort(hostLockPort(key, { fs }), { net, timeoutMs });
  return r.state === "answer" && r.holder.key === key && r.holder.protocol === PROTOCOL
    ? r.holder
    : null;
}

function readJson(fs, p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function readToken(fs, p) {
  try {
    return fs.readFileSync(p, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * Attach to `holder` (from acquireHostLock): wait up to `waitMs` for a host.json whose nonce hashes
 * to the holder's id and whose pid is alive, plus the session token, and for that record's HTTP
 * endpoint to prove it holds the token (verifyHolder). Never writes; the token is returned only
 * after the proof. → { url, token, port, nonce, host }. When the holder disappears while waiting,
 * ONE fresh acquireHostLock runs (unless `acquire: false`): it returns { lock } when this process
 * got the lock, or attaches to the new holder. Throws HostLockError ATTACH_TIMEOUT / HOST_GONE.
 */
export async function attachToHost(home, holder, o = {}) {
  const { waitMs = 10000, pollMs = 50, probeEveryMs = 500, acquire = true } = o;
  const { net = nodeNet, fs = nodeFs, now = Date.now, isAlive = pidAlive } = o;
  const p = homePaths(home);
  const port = hostLockPort(hostLockKey(home, { fs }), { fs });
  const end = now() + waitMs;
  let probed = now();
  let gone = false;
  while (now() < end) {
    const host = readJson(fs, p.hostFile);
    const fits =
      host?.protocol === PROTOCOL &&
      typeof host.nonce === "string" &&
      holderId(host.nonce) === holder.id &&
      Number.isInteger(host.port) &&
      isAlive(host.pid);
    const token = fits ? readToken(fs, p.linkToken) : null;
    if (token && (await verifyHolder(host, token)))
      return { url: host.url, token, port: host.port, nonce: host.nonce, host };
    if (now() - probed >= probeEveryMs) {
      probed = now();
      const r = await probePort(port, { net });
      if (r.state !== "answer" || r.holder.id !== holder.id) {
        gone = true;
        break;
      }
    }
    await delay(pollMs);
  }
  if (!gone) throw new HostLockError("ATTACH_TIMEOUT", "the Studio host did not publish in time");
  if (!acquire) throw new HostLockError("HOST_GONE", "the Studio host stopped");
  const fresh = await acquireHostLock(home, { net, fs });
  if (fresh.held) return { lock: fresh };
  return attachToHost(home, fresh.holder, { ...o, acquire: false });
}
