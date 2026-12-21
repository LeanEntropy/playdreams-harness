// Detect the user's GitHub login from local state only (pd-gdk plan §12.1): the ssh greeting, the
// gh CLI's login, git config github.user, then the owner of a github.com origin remote. A hint, never
// proof. No network call of its own, and nothing here reads the gh CLI's token (`gh api user`
// prints the login only): the gh token is read once, after the user's consent, by pd-key-gh.mjs
// alone. probeSilent() says which silent sign-in method this machine looks ready for, sending
// nothing (the Studio probe and the consent line use it).
import { spawnSyncCmd } from "./env-child.mjs";
import { ghLoggedIn } from "./pd-key-gh.mjs";
import { localCandidates } from "./pd-key-ssh.mjs";

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GREETING_RE = /^Hi ([^\s!]+)! /m;
const REMOTE_RES = [
  /^(?:https?|git|ssh):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([^/]+)\//i,
  /^(?:[^@/]+@)?github\.com:\/?([^/]+)\//i,
];

const defaultRun = (cmd, args, opts) => spawnSyncCmd(cmd, args, opts);
const asLogin = (v) => {
  const s = String(v ?? "").trim();
  return LOGIN_RE.test(s) ? s : null;
};

export function ownerOfRemote(url) {
  const u = String(url ?? "").trim();
  for (const re of REMOTE_RES) {
    const m = re.exec(u);
    if (m) return asLogin(m[1]);
  }
  return null;
}

export async function detectLogin({
  run = defaultRun,
  root = process.cwd(),
  timeoutMs = 10000,
} = {}) {
  const opts = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Math.min(timeoutMs, 10000),
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
  };
  const call = (cmd, args) => {
    try {
      return run(cmd, args, opts) ?? {};
    } catch {
      return {};
    }
  };
  const okOut = (r) => (r.status === 0 ? r.stdout : null);

  // ssh exits 1 even on success; the greeting on stderr is the signal.
  const ssh = call("ssh", [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "git@github.com",
  ]);
  const greeted = asLogin(GREETING_RE.exec(String(ssh.stderr ?? ""))?.[1]);
  if (greeted) return { login: greeted, source: "ssh" };

  const gh = asLogin(okOut(call("gh", ["api", "user", "--jq", ".login"])));
  if (gh) return { login: gh, source: "gh" };

  const cfg = asLogin(okOut(call("git", ["config", "--get", "github.user"])));
  if (cfg) return { login: cfg, source: "git-config" };

  const owner = ownerOfRemote(okOut(call("git", ["-C", root, "remote", "get-url", "origin"])));
  if (owner) return { login: owner, source: "remote" };
  return null;
}

/** "gh" (gh CLI logged in) | "ssh" (a usable local SSH key) | null. Local only; sends nothing. */
export async function probeSilent({ run = defaultRun, env = process.env, home, fs } = {}) {
  if (ghLoggedIn({ run, env })) return "gh";
  const keys = await localCandidates({
    run,
    env,
    ...(home ? { home } : {}),
    ...(fs ? { fs } : {}),
  });
  return keys.some((k) => !k.encrypted) ? "ssh" : null;
}
