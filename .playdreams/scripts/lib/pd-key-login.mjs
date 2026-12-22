// PD key management behind pd-key.mjs: key storage, ensure, status, rotate, logout. Sign-in itself is
// website-only (lib/pd-key-signin.mjs → lib/pd-key-connect.mjs). `ensure` keeps the user key file
// current without a question: a PD key from any source is checked with whoami and copied to the user
// file; an old (non-pdk_) token is never a key and never copied; no key → "missing" with the connect
// fix line (it never starts a sign-in). Every function returns a Result (`notes` for stderr, `lines`
// for stdout); no Result ever carries the key itself.
import nodeFs, { rmSync } from "node:fs";
import { join } from "node:path";
import { authRequest, authUrl } from "./pd-auth-client.mjs";
import { markSignedOut } from "./pd-key-candidates.mjs";
import { readKeyFile, tightenKeyFile, withKeyFileLock, writeKeyFile } from "./pd-key-file.mjs";
import { fixLine } from "./pd-key-reasons.mjs";
import { resolvePdKey } from "./pd-key-resolve.mjs";

/**
 * The reconnect line names the servers in <root>/.mcp.json whose entry references
 * PLAYDREAMS_MCP_TOKEN (the keyed PD servers), in file order; none or unreadable → a generic line.
 */
export function reconnectLine(root = process.cwd(), { fsLike = nodeFs } = {}) {
  let names = [];
  try {
    const servers = JSON.parse(fsLike.readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers;
    names = Object.entries(servers ?? {})
      .filter(([, entry]) => JSON.stringify(entry).includes("PLAYDREAMS_MCP_TOKEN"))
      .map(([name]) => name);
  } catch {
    /* unreadable: the generic line */
  }
  const what = names.length ? names.join(", ") : "the PlayDreams servers";
  return `Reconnect MCP servers: /mcp → reconnect ${what} (or restart Claude Code).`;
}

const result = (ok, reason, extra = {}) => ({ ok, reason, notes: [], lines: [], ...extra });
function failure(reason, extra = {}) {
  const fix = fixLine(reason, { login: extra.login });
  return result(false, reason, { ...extra, fix });
}

/**
 * True when the project's MCP config has a direct HTTP entry for a keyed PD server: it gets its key
 * from the headers helper at connect time, so one that connected with no key never listed its tools
 * until it reconnects. The unified playdreams server re-resolves the key on its own.
 */
export function hasDirectPdEntry(root, { fsLike = nodeFs } = {}) {
  try {
    const servers = JSON.parse(fsLike.readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers;
    return Object.values(servers ?? {}).some(
      (e) => e?.type === "http" && JSON.stringify(e).includes("PLAYDREAMS_MCP_TOKEN"),
    );
  } catch {
    return false;
  }
}

/**
 * Lines printed after a key is written or confirmed (`confirmed`). The reconnect line only when no
 * key was there before (`hadKey` false) and the project has a direct HTTP PD entry: a keyed entry
 * picks up a replacement key on its own 401/403 retry (sign-in plan §9). The pd-gdk catalogue is
 * refreshed, then a pending design-knowledge rename (pdGdkState) is completed
 * (migrations/pd-gdk.mjs); its lines are appended. Never fails.
 */
export async function afterKey({ root, env, keyFile, confirmed = false, hadKey = false } = {}) {
  const lines = !confirmed && !hadKey && hasDirectPdEntry(root) ? [reconnectLine(root)] : [];
  if (!root) return lines;
  try {
    const { refreshCatalogue } = await import("../gdk-cache.mjs");
    await refreshCatalogue({ root, env, keyFile });
  } catch {
    /* the lazy refresh in gdk-cache.mjs retries later */
  }
  try {
    const m = await import("../migrations/pd-gdk.mjs");
    if (m.pdGdkState(root) === "pending") {
      // refreshed just above, so the migration's own refresh is skipped
      const r = await m.probeAndComplete(root, { env, refresh: async () => {} });
      for (const l of r.lines) if (!lines.includes(l)) lines.push(l);
    }
  } catch {
    /* the next update or ensure retries the migration */
  }
  return lines;
}

// Writes a new key, keeping the install's own fields (install_id, no_trial, signout_gen), dropping all
// about the old key. kind/account/provider/expires_at are written when given (a shared GitHub key
// has no kind). Returns { hadKey }: the key file held a key before. Sync: callers hold the lock.
export function saveKey(keyFile, k, env, run) {
  const { key, key_id, login, method } = k;
  const cur = readKeyFile(keyFile) ?? {};
  const hadKey = typeof cur.key === "string";
  const prev = cur.identity;
  const identity = { ...(prev?.login === login ? prev : {}), method, login };
  const meta = {};
  for (const f of ["kind", "account", "provider", "expires_at"]) if (k[f]) meta[f] = k[f];
  const keep = { signout_gen: cur.signout_gen }; // undefined drops out of the JSON
  for (const f of ["install_id", "no_trial"]) if (cur[f] !== undefined) keep[f] = cur[f];
  writeKeyFile(
    keyFile,
    {
      ...keep,
      key,
      key_id,
      ...meta,
      identity,
      issued_at: new Date().toISOString(),
      auth_url: authUrl(env),
    },
    { run },
  );
  return { hadKey };
}

async function whoami(key, { env, fetchFn }) {
  const r = await authRequest("/v1/whoami", { key, env, fetchFn });
  if (r.status === 200) return { ok: true, body: r.body };
  if (r.status === 0 || r.status === 503) return { ok: false, reason: "unreachable" };
  return { ok: false, reason: r.body.reason ?? r.body.error ?? "unknown" };
}

export async function ensure({ root, env = process.env, fetchFn = fetch, run, keyFile } = {}) {
  const found = resolvePdKey({ root, osEnv: env, keyFile });
  const remembered = readKeyFile(keyFile)?.identity?.login;
  if (found.key) {
    const w = await whoami(found.key, { env, fetchFn });
    if (!w.ok) return failure(w.reason, { login: remembered, source: found.source });
    const k = { key: found.key, key_id: w.body.key_id, login: w.body.login };
    await withKeyFileLock(keyFile, () => {
      if (found.source !== "user-file" && readKeyFile(keyFile)?.key !== found.key)
        saveKey(keyFile, k, env, run);
    });
    const lines = await afterKey({ root, env, keyFile, confirmed: true });
    const { body: b } = w;
    const acl = found.source === "user-file" ? tightenKeyFile(keyFile, run ? { run } : {}) : null;
    const notes = acl ? [acl] : [];
    return result(true, "ok", {
      login: b.login,
      key_id: b.key_id,
      source: found.source,
      lines,
      notes,
    });
  }
  return failure("missing", { login: remembered });
}

export async function status({ root, env = process.env, fetchFn = fetch, keyFile, run } = {}) {
  const found = resolvePdKey({ root, osEnv: env, keyFile });
  const login = readKeyFile(keyFile)?.identity?.login;
  if (!found.key) return failure("missing", { login });
  const notes = [];
  if (found.source === "user-file") {
    // Our own file: tighten a loose ACL / mode in place; a note only when it changed or did not take.
    const acl = tightenKeyFile(keyFile, run ? { run } : {});
    if (acl) notes.push(acl);
  }
  const w = await whoami(found.key, { env, fetchFn });
  if (!w.ok) return failure(w.reason, { login, source: found.source, notes });
  const b = w.body;
  return result(true, "ok", {
    login: b.login,
    key_id: b.key_id,
    source: found.source,
    usedToday: b.usedToday,
    dailyLimit: b.dailyLimit,
    signins: Array.isArray(b.signins) ? b.signins.slice(0, 3) : [],
    notes,
  });
}

export async function rotate({ root, env = process.env, fetchFn = fetch, keyFile, run } = {}) {
  const found = resolvePdKey({ root, osEnv: env, keyFile });
  const login = readKeyFile(keyFile)?.identity?.login;
  if (!found.key) return failure("missing", { login });
  const r = await authRequest("/v1/rotate", { method: "POST", key: found.key, env, fetchFn });
  if (r.status === 0 || r.status === 503) return failure("unreachable", { login });
  if (r.status !== 200 || !r.body.key) {
    return failure(r.body.reason ?? r.body.error ?? "unknown", { login, source: found.source });
  }
  const notes =
    found.source === "user-file"
      ? []
      : [`[pd-key] note: the old key in ${found.source} no longer works; remove it there`];
  const prev = readKeyFile(keyFile)?.identity?.method;
  const k = { ...r.body, login: r.body.login ?? login, method: prev };
  await withKeyFileLock(keyFile, () => saveKey(keyFile, k, env, run));
  const lines = await afterKey({ root, env, keyFile, hadKey: true });
  return result(true, "ok", { login: r.body.login, key_id: r.body.key_id, notes, lines });
}

// Removes the key and everything about it (install_id, no_trial stay). Sync: callers hold the lock.
export function logout({ keyFile, run } = {}) {
  const cur = readKeyFile(keyFile) ?? {};
  const keep = {};
  for (const f of ["install_id", "no_trial"]) if (cur[f] !== undefined) keep[f] = cur[f];
  keep.signout_gen = (cur.signout_gen | 0) + 1; // a completion begun before this installs nothing
  if (Object.keys(keep).length > 1) writeKeyFile(keyFile, keep, { run });
  else rmSync(keyFile, { force: true });
  markSignedOut(keyFile, run); // silent candidates: tombstones (revoke/cancel only); grants go
  return result(true, "ok");
}
