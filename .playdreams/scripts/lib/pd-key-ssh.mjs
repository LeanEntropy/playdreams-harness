// The SSH-signature sign-in method (spec §7.3, method 1): sign pd-auth's one-time nonce with a local
// key whose public half is listed on github.com/<login>.keys. The private key never leaves the box;
// a passphrase-protected key with no agent is skipped without spawning ssh-keygen (it would prompt on
// the terminal). Skippable outcomes carry a one-line `note`; refusals that end the login are
// `terminal`. No result, note or argv ever carries the PD key except the success result's `key`.
// With `newKey` (a device key the caller made) only its hash goes out, as `new_key_hash`, with the
// install id, and the trial key (if any) as the bearer so pd-auth retires it. A proof whose answer
// is lost or 5xx is `indeterminate` (the key may be installed).
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSyncCmd } from "./env-child.mjs";
import { authRequest, githubKeys } from "./pd-auth-client.mjs";
import { keyHash, keyIdOf } from "./pd-key-file.mjs";
import { fixLine } from "./pd-key-reasons.mjs";

const NAMESPACE = "pd-auth";
const SIGN_TIMEOUT_MS = 10000;
const KEY_LINE_RE = /^((?:ssh|ecdsa|sk)-[A-Za-z0-9@.-]+)\s+([A-Za-z0-9+/]+={0,3})(?:\s|$)/;
const TERMINAL = new Set(["not-allowlisted", "identity-mismatch", "revoked", "suspended"]);

const defaultRun = (cmd, args, opts) => spawnSyncCmd(cmd, args, opts);
const runOpts = (env) => ({
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
  timeout: SIGN_TIMEOUT_MS,
  env: { ...env, SSH_ASKPASS_REQUIRE: "never" },
});

const parseLine = (line) => {
  const m = KEY_LINE_RE.exec(String(line ?? "").trim());
  return m ? { type: m[1], blob: m[2] } : null;
};

const DASH = "-----";
const OPENSSH_LABEL = ["OPENSSH", "PRIVATE", "KEY"].join(" ");
const MAGIC = Buffer.from("openssh-key-v1\0");

// OpenSSH format: the cipher name follows the magic; anything but "none" is encrypted, and a body
// that cannot be parsed counts as encrypted (never risk a passphrase prompt). Legacy PEM: ENCRYPTED.
export function isEncryptedPrivateKey(text) {
  const s = String(text ?? "");
  const begin = `${DASH}BEGIN ${OPENSSH_LABEL}${DASH}`;
  const at = s.indexOf(begin);
  if (at !== -1) {
    const end = s.indexOf(`${DASH}END ${OPENSSH_LABEL}${DASH}`, at);
    const b64 = s.slice(at + begin.length, end === -1 ? undefined : end).replace(/\s+/g, "");
    const buf = Buffer.from(b64, "base64");
    if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) return true;
    const len = buf.readUInt32BE(MAGIC.length);
    const start = MAGIC.length + 4;
    if (start + len > buf.length) return true;
    return buf.subarray(start, start + len).toString("latin1") !== "none";
  }
  if (/BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(s)) return /ENCRYPTED/.test(s);
  return false;
}

// Agent keys first (ssh-add -L), then ~/.ssh/id_*.pub with a private half beside it. A file key the
// agent already holds is listed once, as the agent's.
export async function localCandidates({
  run = defaultRun,
  home = homedir(),
  fs = nodeFs,
  env = process.env,
} = {}) {
  const out = [];
  const seen = new Set();
  let agent;
  try {
    agent = run("ssh-add", ["-L"], runOpts(env));
  } catch {
    agent = null;
  }
  if (agent && agent.status === 0) {
    for (const raw of String(agent.stdout ?? "").split(/\r?\n/)) {
      const k = parseLine(raw);
      if (!k || seen.has(`${k.type} ${k.blob}`)) continue;
      seen.add(`${k.type} ${k.blob}`);
      out.push({ publicKeyLine: `${k.type} ${k.blob}`, source: "agent", encrypted: false });
    }
  }
  const dir = join(home, ".ssh");
  let names = [];
  try {
    names = fs
      .readdirSync(dir)
      .filter((n) => /^id_[^.]+\.pub$/.test(n))
      .sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    const priv = join(dir, name.slice(0, -4));
    let k;
    let privText;
    try {
      k = parseLine(fs.readFileSync(join(dir, name), "utf8"));
      privText = fs.readFileSync(priv, "utf8");
    } catch {
      continue;
    }
    if (!k || seen.has(`${k.type} ${k.blob}`)) continue;
    seen.add(`${k.type} ${k.blob}`);
    out.push({
      publicKeyLine: `${k.type} ${k.blob}`,
      source: "file",
      path: priv,
      encrypted: isEncryptedPrivateKey(privText),
    });
  }
  return out;
}

// The first candidate whose type and blob GitHub lists; a usable (unencrypted) match beats an
// encrypted one.
export function pickKey(candidates, githubLines) {
  const listed = new Set(
    (githubLines ?? [])
      .map(parseLine)
      .filter(Boolean)
      .map((k) => `${k.type} ${k.blob}`),
  );
  const matches = (candidates ?? []).filter((c) => {
    const k = parseLine(c?.publicKeyLine);
    return k && listed.has(`${k.type} ${k.blob}`);
  });
  return matches.find((c) => !c.encrypted) ?? matches[0] ?? null;
}

const skip = (reason, detail) => ({
  ok: false,
  reason,
  note: `[pd-key] note: SSH sign-in skipped: ${detail}`,
});
const stop = (reason) => ({ ok: false, reason, terminal: true });

// Signs `nonce` with the picked key; returns the armored signature or null.
function sign(pick, nonce, { run, env }) {
  const dir = nodeFs.mkdtempSync(join(tmpdir(), `pdkey-${randomBytes(4).toString("hex")}-`));
  try {
    let file = pick.path;
    if (pick.source === "agent") {
      file = join(dir, "agent-key.pub");
      nodeFs.writeFileSync(file, `${pick.publicKeyLine}\n`, { mode: 0o600 });
    }
    const nonceFile = join(dir, "nonce");
    nodeFs.writeFileSync(nonceFile, nonce, { mode: 0o600 });
    let r;
    try {
      r = run("ssh-keygen", ["-Y", "sign", "-n", NAMESPACE, "-f", file, nonceFile], runOpts(env));
    } catch {
      return { error: "unavailable" };
    }
    if (r?.error && r.status == null) return { error: "unavailable" };
    if (r?.status !== 0) return { error: "failed" };
    try {
      return { signature: nodeFs.readFileSync(`${nonceFile}.sig`, "utf8") };
    } catch {
      return { error: "failed" };
    }
  } finally {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function sshMethod({
  login,
  invite,
  newKey,
  install_id,
  label,
  trialKey,
  env = process.env,
  fetchFn = fetch,
  run = defaultRun,
  home = homedir(),
  fs = nodeFs,
} = {}) {
  if (!login) return stop("missing-github");
  const listed = await githubKeys(login, { env, fetchFn });
  if (listed === undefined)
    return skip("ssh-unavailable", `could not read github.com/${login}.keys`);
  if (!listed?.length) return skip("no-ssh-key-on-github", fixLine("no-ssh-key-on-github"));

  const candidates = await localCandidates({ run, home, fs, env });
  if (!candidates.length) return skip("ssh-unavailable", "no SSH key in ssh-agent or ~/.ssh");
  const pick = pickKey(candidates, listed);
  if (!pick) {
    return skip(
      "no-ssh-key-on-github",
      `none of your local SSH keys is listed on github.com/${login}.keys`,
    );
  }
  if (pick.encrypted) return skip("ssh-sign-failed", fixLine("ssh-sign-failed"));

  const ch = await authRequest("/v1/login/challenge", {
    method: "POST",
    body: { login },
    env,
    fetchFn,
  });
  if (ch.status === 0 || ch.status === 503) return stop("unreachable", login);
  if (ch.status !== 200 || typeof ch.body.nonce !== "string") {
    return skip("ssh-unavailable", `pd-auth refused the challenge (${ch.body.error ?? ch.status})`);
  }

  const signed = sign(pick, ch.body.nonce, { run, env });
  if (signed.error === "unavailable") return skip("ssh-unavailable", "ssh-keygen is not installed");
  if (signed.error) return skip("ssh-sign-failed", fixLine("ssh-sign-failed"));

  const body = {
    login,
    nonce: ch.body.nonce,
    public_key: pick.publicKeyLine,
    signature: signed.signature,
  };
  if (invite) body.invite = invite;
  if (newKey) Object.assign(body, { new_key_hash: keyHash(newKey), install_id, label });
  const r = await authRequest("/v1/login/ssh", {
    method: "POST",
    body,
    key: trialKey,
    env,
    fetchFn,
  });
  // With new_key_hash pd-auth installs OUR key and returns none; an old pd-auth returns its own.
  const key = r.body.key ?? newKey;
  if (r.status === 200 && key) {
    const out = {
      ok: true,
      key,
      key_id: r.body.key_id ?? keyIdOf(key),
      login: r.body.login ?? login,
    };
    if (!r.body.key) Object.assign(out, { kind: "device", provider: "github" });
    return { ...out, account: r.body.account ?? out.login };
  }
  const error = r.body.error;
  // The proof went out and no answer settles it: the key may be installed (whoami tells).
  if (r.status === 0 || r.status >= 500)
    return { ...stop("unreachable", login), indeterminate: true };
  if (TERMINAL.has(error)) return stop(error, login);
  if (error === "no-ssh-key-on-github") return skip(error, fixLine(error));
  if (["key-not-on-github", "ssh-verify-failed", "nonce-invalid"].includes(error)) {
    return skip("ssh-sign-failed", `pd-auth did not accept the signature (${error})`);
  }
  return skip("ssh-unavailable", `pd-auth answered ${r.status}${error ? ` ${error}` : ""}`);
}
