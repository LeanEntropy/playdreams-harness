// Link-key bindings: each link process sends its own random key K (process memory only) on
// register. The host keeps only sha256(K) per linkId, in chat/link-keys.json beside messages.jsonl
// (gitignored, replaced atomically, read again by the next host after a takeover). The first
// register of a linkId binds it; every later one must present K, compared in constant time.
// Bindings of links that are gone, whose pid is dead and that hold no open message are pruned.
import { createHash, timingSafeEqual } from "node:crypto";
import nodeFs from "node:fs";
import { dirname } from "node:path";
import { isLinkId } from "./link-hub.mjs";

const KEY_RE = /^[0-9a-f]{64}$/;
export const isLinkKey = (k) => typeof k === "string" && KEY_RE.test(k);
const hashOf = (k) => createHash("sha256").update(k).digest("hex");

/**
 * createLinkKeys({ file, fs, keep }) → { check(linkId, key) → "new"|"ok"|"bad", bind(linkId, key,
 * pid), prune() }. `file` null keeps the bindings in memory only (tests). `keep(linkId, pid)` says
 * a binding must stay (the link is registered, its pid lives, or a message is open for it).
 */
export function createLinkKeys({ file = null, fs = nodeFs, keep = () => true } = {}) {
  let map = {};
  if (file) {
    try {
      const v = JSON.parse(fs.readFileSync(file, "utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) map = v;
    } catch {}
  }
  function save() {
    if (!file) return;
    fs.mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(map)}\n`, { mode: 0o600 });
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (e) {
        if (i >= 4) {
          fs.rmSync(tmp, { force: true });
          throw e;
        }
      }
    }
  }
  const keys = {
    check(linkId, key) {
      const b = map[linkId];
      if (!b) return "new";
      if (!isLinkKey(key) || typeof b.hash !== "string") return "bad";
      return timingSafeEqual(Buffer.from(hashOf(key)), Buffer.from(b.hash.padEnd(64).slice(0, 64)))
        ? "ok"
        : "bad";
    },
    /** Record (or refresh the pid of) a binding the caller just checked, then prune. */
    bind(linkId, key, pid) {
      map[linkId] = { hash: hashOf(key), pid: Number.isInteger(pid) ? pid : null };
      keys.prune(linkId);
    },
    /** Drop every binding `keep` lets go, except `except`, and save. */
    prune(except) {
      for (const [id, b] of Object.entries(map))
        if (id !== except && !keep(id, b?.pid ?? null)) delete map[id];
      save();
    },
  };
  return keys;
}

const refuse = (status, code, error) => ({ status, body: { ok: false, code, error } });

/**
 * POST /api/link/register: the key first (format, then the binding), then the hub. → { status,
 * body }. The body carries the fresh per-link secret and only this link's own summary (other
 * links' ids are a page concern: retargeting is a page action), plus how many links there are.
 */
export function registerLink(hub, linkKeys, b) {
  if (!isLinkId(b?.linkId)) return refuse(400, "BAD_LINK_ID", "bad linkId");
  // A present but malformed key is the caller's bug (400); a missing or wrong key for a bound
  // linkId is a refusal of identity (403); a new linkId cannot bind without a key (400).
  if (b.key !== undefined && !isLinkKey(b.key))
    return refuse(400, "BAD_LINK_KEY", "the link key must be 64 hex characters");
  if (linkKeys.check(b.linkId, b.key) === "bad")
    return refuse(403, "BAD_LINK_KEY", "this link id is bound to another process's key");
  if (!isLinkKey(b.key))
    return refuse(400, "BAD_LINK_KEY", "register needs this process's link key (64 hex)");
  const link = hub.register(b);
  linkKeys.bind(b.linkId, b.key, link.pid);
  return {
    status: 200,
    body: {
      ok: true,
      link,
      links: [link],
      linkCount: hub.list().length,
      secret: hub.secretOf(b.linkId),
    },
  };
}
