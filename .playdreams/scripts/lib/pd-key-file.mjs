// The user's PD key file: ~/.playdreams/auth/pd-key.json (PLAYDREAMS_MCP_TOKEN_FILE overrides the
// path; that variable holds a path, never a key). Directory 0700, file 0600 on POSIX; on Windows the
// file's ACL is the current user only (icacls). Written atomically (temp file + rename). It only ever holds a PD key, never a legacy token: a `key` that
// is not PD-key-shaped is dropped on read. No function here prints or returns a value for logging.
// Fields: key, key_id, kind ("trial" | "device"; absent = a shared GitHub key), account, provider,
// expires_at (trial), identity, issued_at, auth_url, install_id (kept on sign-out), no_trial,
// signout_gen (raised by every sign-out) and trial_pending (a trial key not yet registered; resolvers
// read only `key`).
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSyncCmd } from "./env-child.mjs";

// Every read-check-replace of the key file and its pending files runs under this lock.
export { withKeyFileLock } from "./pd-key-lock.mjs";

export const PD_KEY_VAR = "PLAYDREAMS_MCP_TOKEN";
export const PD_KEY_RE = /^pdk_[0-9A-Za-z]{43}$/;
export const isPdKey = (v) => typeof v === "string" && PD_KEY_RE.test(v);

// A new PD key made on this machine (pd-auth's format: pdk_ + 43 base62 of 32 random bytes). The
// server only ever sees keyHash(key); key_id is that hash's first 8 hex, as pd-auth computes it.
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function generatePdKey(bytes = randomBytes(32)) {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
  let out = "";
  while (n > 0n) {
    out = B62[Number(n % 62n)] + out;
    n /= 62n;
  }
  return `pdk_${out.padStart(43, "0")}`;
}
export const keyHash = (key) => createHash("sha256").update(key).digest("hex");
export const keyIdOf = (key) => keyHash(key).slice(0, 8);
const INSTALL_ID_RE = /^[0-9a-f]{32}$/;
export const isInstallId = (v) => typeof v === "string" && INSTALL_ID_RE.test(v);

const KEY_FILE_NAME = "pd-key.json";
const defaultKeyFile = (home) => join(home, ".playdreams", "auth", KEY_FILE_NAME);
const overrideOf = (env) => {
  const o = env?.PLAYDREAMS_MCP_TOKEN_FILE;
  return typeof o === "string" && o.trim() !== "" ? o : null;
};
// The override is honoured only when its basename is exactly pd-key.json, so the secret-read guard's
// basename rule covers every key, pending and temp file the harness can ever write.
const validOverride = (o) => o.replaceAll("\\", "/").split("/").pop() === KEY_FILE_NAME;

// Never throws (mcp-headers calls it on every connect).
export function keyFilePath({ env = process.env, home = homedir() } = {}) {
  const o = overrideOf(env);
  return o && validOverride(o) ? o : defaultKeyFile(home);
}

/** The stderr note for an ignored override, or null. Names the path used, never a value. */
export function keyFileOverrideNote(env = process.env, { home = homedir() } = {}) {
  const o = overrideOf(env);
  if (!o || validOverride(o)) return null;
  return `[pd-key] note: PLAYDREAMS_MCP_TOKEN_FILE must end in ${KEY_FILE_NAME}; using ${defaultKeyFile(home)}`;
}

// The writer's temp file: `<name>.<pid>.<hex>.tmp`, so it keeps the pd-key.json prefix the guard keys on.
export const tmpPathFor = (path) => `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

export function readKeyFile(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if ("key" in data && !isPdKey(data.key)) delete data.key;
  if ("trial_pending" in data && !isPdKey(data.trial_pending)) delete data.trial_pending;
  if ("install_id" in data && !isInstallId(data.install_id)) delete data.install_id;
  return data;
}

/**
 * This install's id (16 random bytes as hex), kept in the key file as `install_id`. Created on
 * first use; sign-out keeps it, so an install never gets a second trial. Returns the id.
 */
export function ensureInstallId(path, { run } = {}) {
  const cur = readKeyFile(path) ?? {};
  if (isInstallId(cur.install_id)) return cur.install_id;
  const install_id = randomBytes(16).toString("hex");
  writeKeyFile(path, { ...cur, install_id }, { run });
  return install_id;
}

// The icacls principal for the current user: DOMAIN\user when the domain is known.
const currentUser = (env) =>
  env.USERDOMAIN ? `${env.USERDOMAIN}\\${env.USERNAME}` : String(env.USERNAME ?? "");

/**
 * Windows: the file's own ACL becomes the current user only (inherited entries such as a
 * `CodexSandboxUsers` group from the profile are dropped). A file ACL on our own file, nothing
 * else. Best effort: false when icacls is missing or fails (the status check still warns).
 */
export function restrictFileAcl(path, { run = defaultRun, env = process.env } = {}) {
  const user = currentUser(env);
  if (!user) return false;
  try {
    const r = run("icacls", [path, "/inheritance:r", "/grant:r", `${user}:F`]);
    return (r?.status ?? 1) === 0;
  } catch {
    return false;
  }
}

export function writeKeyFile(
  path,
  data,
  { platform = process.platform, run = defaultRun, env = process.env } = {},
) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== "win32") chmodSync(dir, 0o700);
  const tmp = tmpPathFor(path);
  try {
    // Windows: lock the empty temp file down BEFORE the key lands in it; the rename keeps its ACL.
    // When that fails nothing secret is written: the empty temp goes and the old file stays.
    if (platform === "win32") {
      writeFileSync(tmp, "");
      if (!restrictFileAcl(tmp, { run, env })) {
        throw new Error(
          `could not restrict ${tmp} to the current user (icacls); key file unchanged`,
        );
      }
    }
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    if (platform !== "win32") chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function rememberIdentity(path, login, { run } = {}) {
  const cur = readKeyFile(path) ?? {};
  const prev = cur.identity && typeof cur.identity === "object" ? cur.identity : {};
  // Another login's method/github_id would describe someone else: keep them only for the same login.
  const identity = prev.login === login ? { ...prev, login } : { login };
  writeKeyFile(path, { ...cur, identity }, { run });
}

export const pendingPath = (keyFile) => `${keyFile}.pending`;
/** The key file's sign-out generation (signout_gen; 0 when absent). Every sign-out raises it. */
export const signoutGen = (f) =>
  Number.isInteger(f?.signout_gen) && f.signout_gen > 0 ? f.signout_gen : 0;

const TRUSTED = new Set(["system", "administrators"]);
const defaultRun = (cmd, args) =>
  spawnSyncCmd(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 });

// Windows only: names every principal on the file's ACL other than the current user, SYSTEM and
// Administrators. icacls prints the path before the first entry, then one `PRINCIPAL:(perms)` per line.
export function aclWarning(
  path,
  { platform = process.platform, run = defaultRun, env = process.env } = {},
) {
  if (platform !== "win32") return null;
  const others = aclOthers(path, { run, env });
  if (!others?.length) return null;
  const fix = `icacls "${path}" /inheritance:r /grant:r "${currentUser(env) || "%USERNAME%"}:F"`;
  return `[pd-key] note: ${path} is readable by ${others.join(", ")}; tighten it (current user only): ${fix}`;
}

/** The principals on the file's ACL other than the current user, SYSTEM and Administrators; null when icacls fails. */
function aclOthers(path, { run, env }) {
  let out;
  try {
    const r = run("icacls", [path]);
    out = typeof r === "string" ? r : (r?.stdout ?? "");
  } catch {
    return null;
  }
  const me = String(env.USERNAME ?? "").toLowerCase();
  const others = [];
  for (const raw of String(out).split(/\r?\n/)) {
    const line = (raw.startsWith(path) ? raw.slice(path.length) : raw).trim();
    const m = /^(.+?):\(/.exec(line);
    if (!m) continue;
    const principal = m[1];
    const short = principal.split("\\").pop().toLowerCase();
    if (TRUSTED.has(short) || (me && short === me)) continue;
    if (!others.includes(principal)) others.push(principal);
  }
  return others;
}

/**
 * Tighten an EXISTING key file (ours: the harness wrote it) to the current user only, for a file
 * created loose before writeKeyFile restricted it, or one another tool's ACE was added to (e.g. a
 * `CodexSandboxUsers` grant). Windows: icacls /inheritance:r /grant:r user:F, then /remove:g each
 * explicit leftover principal; POSIX: chmod 600. Never reads the contents. Returns the stderr note:
 * null when already tight, a "tightened" line, or the manual-fix warning when it did not take.
 */
export function tightenKeyFile(
  path,
  {
    platform = process.platform,
    run = defaultRun,
    env = process.env,
    fsLike = { statSync, chmodSync },
  } = {},
) {
  if (platform !== "win32") {
    let mode;
    try {
      mode = fsLike.statSync(path).mode & 0o777;
    } catch {
      return null;
    }
    if ((mode & 0o077) === 0) return null;
    const was = mode.toString(8);
    try {
      fsLike.chmodSync(path, 0o600);
      return `[pd-key] note: tightened ${path} to current user only (mode ${was} -> 600)`;
    } catch {
      return `[pd-key] note: ${path} is readable by group or others (mode ${was}); tighten it: chmod 600 "${path}"`;
    }
  }
  const before = aclOthers(path, { run, env });
  if (!before?.length) return null;
  restrictFileAcl(path, { run, env });
  for (const p of aclOthers(path, { run, env }) ?? []) {
    try {
      run("icacls", [path, "/remove:g", /^S-1-/.test(p) ? `*${p}` : p]);
    } catch {
      /* the re-check below reports what is left */
    }
  }
  return (
    aclWarning(path, { platform, run, env }) ??
    `[pd-key] note: tightened ${path} to current user only (removed ${before.join(", ")})`
  );
}
