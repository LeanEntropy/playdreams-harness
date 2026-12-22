// pd-key — sign in to PlayDreams and manage your PD key (the one PLAYDREAMS_MCP_TOKEN for every
// hosted service). Argv parsing, output and exit codes only; the logic is lib/pd-key-login.mjs and
// lib/pd-key-signin.mjs. Sign-in is website-only (`connect`: the PlayDreams connect page, Google or
// GitHub); the retired methods' flags print RETIRED_LINE. No output ever carries a key, only its
// key_id. Run with --help for the command list.
import "./lib/script-run.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { connectPoll } from "./lib/pd-key-connect.mjs";
import { keyFileOverrideNote, keyFilePath } from "./lib/pd-key-file.mjs";
import { ensure, rotate, status } from "./lib/pd-key-login.mjs";
import { signInStep, signOut } from "./lib/pd-key-signin.mjs";
import { PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { openBrowser } from "./playdreams-mcp/browser-open.mjs";

export const HELP = [
  "  pd-key.mjs connect [--no-browser] [--switch] [--json]   sign in on the website (Google or GitHub)",
  "  pd-key.mjs connect --wait [--json]                      finish a connect in progress",
  "  pd-key.mjs ensure",
  "  pd-key.mjs status [--json]",
  "  pd-key.mjs rotate                                       legacy shared key only (a device key: logout, then connect)",
  "  pd-key.mjs logout                                       sign out of this device",
  "  pd-key.mjs --help    show this usage",
];

// Sign-in is website-only. The retired methods (GitHub CLI token, SSH key, GitHub device code and
// `login --github`) are refused with this line; `--allow-gh` and `--github` elsewhere are ignored
// with a note (an older skill text may still pass them). Nothing reads gh or SSH any more.
export const RETIRED_LINE = `[pd-key] sign-in is website-only now (Google or GitHub at ${PD_USERS_ORIGIN}/connect): run node .playdreams/scripts/pd-key.mjs connect`;
const RETIRED_CMDS = new Set(["login", "detect-login"]);
const IGNORED_NOTE = (flag) =>
  `[pd-key] note: ${flag} is ignored: sign-in is website-only now; nothing from this machine's GitHub or SSH login is read or sent`;

// A valued flag takes the next argument only when it is not itself an option: `connect --github
// --no-browser` keeps the opt-out. A valued flag with no value is set to true and listed in `missing`
// (--root then exits 2; the ignored --github / --invite only get their note).
const VALUED = new Set(["--github", "--invite", "--root"]);
export function parseArgs(argv) {
  const out = { cmd: null, flags: {} };
  const missing = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (VALUED.has(a) && next !== undefined && !next.startsWith("-"))
      out.flags[a.slice(2)] = argv[++i];
    else if (VALUED.has(a)) {
      out.flags[a.slice(2)] = true;
      missing.push(a.slice(2));
    } else if (a.startsWith("--")) out.flags[a.slice(2)] = true;
    else if (!out.cmd) out.cmd = a;
  }
  if (missing.length) out.missing = missing;
  return out;
}

// An injected or fake `run` never stands in for the key file's ACL (icacls): that is always the
// real one, so a fake can never make a key file look locked down.
const ICACLS_OPTS = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 };
const realAcl = (run) =>
  run &&
  ((cmd, args, opts) =>
    cmd === "icacls" ? spawnSyncCmd(cmd, args, ICACLS_OPTS) : run(cmd, args, opts));

// Only the PlayDreams connect page is ever opened: the URL is parsed and must be https on the users
// origin exactly, path /connect, no userinfo. Its query (`code=…&switch=1`) is free: the opener gets
// the URL as one argv element with no shell (browser-open.mjs: the URL protocol handler on Windows,
// never `cmd /c start`, which splits a URL at '&').
export function connectUrlOk(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  const home = new URL(PD_USERS_ORIGIN);
  if (u.protocol !== "https:" || u.username || u.password) return false;
  return u.origin === home.origin && u.pathname === "/connect";
}
export function openConnectPage(url, opts = {}) {
  if (connectUrlOk(url)) openBrowser(url, opts);
}

const connectLine = (r) =>
  r.mode === "loopback"
    ? `[pd-key] pending: finish signing in in your browser: ${r.url}`
    : `[pd-key] pending: open ${r.url} on any device, enter ${r.code}, then Approve`;
const CONNECT_WAIT_MS = 300000;
const okLine = (cmd, r) => {
  if (cmd === "ensure" && !r.method) return `[pd-key] ok: key ${r.key_id} from ${r.source}`;
  if (cmd === "rotate")
    return `[pd-key] ok: rotated — new key ${r.key_id} on this machine; other machines: sign in again with pd-key.mjs connect`;
  if (cmd === "logout" && r.shared)
    return "[pd-key] ok: removed the local key file (other machines keep working; use rotate to cut every copy)";
  if (cmd === "logout") return "[pd-key] ok: signed out of this device";
  if (cmd === "connect") {
    const who = r.account ? `${r.account}${r.provider ? ` (${r.provider})` : ""}` : r.login;
    return `[pd-key] ok: signed in as ${who} (key ${r.key_id}, via ${r.method})`;
  }
  if (cmd === "status") {
    const s = (r.signins ?? [])
      .map((x) => `${x.method} ${x.at} ${x.country} AS${x.asn}${x.flagged ? " FLAGGED" : ""}`)
      .join("; ");
    return `[pd-key] ok: ${r.login} key ${r.key_id} from ${r.source}, ${r.usedToday}/${r.dailyLimit} today; last sign-ins: ${s}`;
  }
  return `[pd-key] ok: signed in as ${r.login} (key ${r.key_id}, via ${r.method})`;
};
const exitOf = (r) => {
  if (r.ok) return 0;
  if (r.reason === "pending") return 3;
  return 1;
};

// connect: the website flow (lib/pd-key-signin.mjs), then holds the loopback listener and waits up
// to 5 minutes. Approve mode with --json returns the code at once (the user must see it); `--wait`
// resumes, re-binding the recorded port.
async function connect(flags, o) {
  const { root, env, keyFile, run, fetchFn, noBrowser, out, err } = o;
  const poll = () => connectPoll({ keyFile, root, env, run, fetchFn, budgetMs: CONNECT_WAIT_MS });
  if (flags.wait) return poll();
  const noB = flags["no-browser"] === true;
  const r = await signInStep({
    root,
    env,
    keyFile,
    run,
    fetchFn,
    restart: true,
    noBrowser: noB,
    switchAccount: flags.switch === true,
  });
  if (r.reason !== "pending" || (flags.json && r.mode === "approve")) return r;
  for (const n of r.notes ?? []) err(n);
  if (r.mode === "loopback" && !noBrowser && connectUrlOk(r.url))
    (o.open ?? openConnectPage)(r.url);
  (flags.json ? err : out)(connectLine(r));
  return poll();
}

export async function main(
  argv,
  {
    env = process.env,
    out = console.log,
    err = console.error,
    run: injectedRun,
    fetchFn,
    open = openConnectPage,
  } = {},
) {
  const { cmd, flags, missing = [] } = parseArgs(argv);
  // Retirement first: `login --help` prints the website-only line and exits 2, like `login`.
  if (RETIRED_CMDS.has(cmd) || flags["github-device"]) {
    err(RETIRED_LINE);
    return 2;
  }
  if (argv.includes("--help") || argv.includes("-h") || cmd === "help" || !cmd) {
    for (const l of HELP) out(l);
    return cmd || argv.length ? 0 : 2;
  }
  if (missing.includes("root")) {
    err("[pd-key] --root needs a value");
    return 2;
  }
  const root = flags.root
    ? resolve(flags.root)
    : resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (const f of ["allow-gh", "github", "invite"])
    if (flags[f] !== undefined) err(IGNORED_NOTE(`--${f}`));
  const note = keyFileOverrideNote(env);
  if (note) err(note);
  const keyFile = keyFilePath({ env });
  const run = realAcl(injectedRun); // undefined: the real icacls
  const base = { root, env, keyFile, run, fetchFn };
  const noBrowser = env.PLAYDREAMS_TEST_CHILD === "1";

  let r;
  if (cmd === "ensure") r = await ensure(base);
  else if (cmd === "status") r = await status(base);
  else if (cmd === "rotate") r = await rotate(base);
  else if (cmd === "logout") r = await signOut(base);
  else if (cmd === "connect") r = await connect(flags, { ...base, noBrowser, out, err, open });
  else {
    err(`[pd-key] unknown command: ${cmd}`);
    for (const l of HELP) out(l);
    return 2;
  }

  for (const n of r.notes ?? []) err(n);
  if (flags.json) {
    out(JSON.stringify(r));
    return exitOf(r);
  }
  if (r.ok) {
    out(okLine(cmd, r));
    for (const l of r.lines) out(l);
  } else if (r.reason === "pending" && cmd === "connect") {
    out(r.url ? connectLine(r) : "[pd-key] pending");
    out("Fix: finish in the browser, then run: pd-key.mjs connect --wait");
  } else if (r.reason === "pending") {
    out("[pd-key] pending");
  } else {
    out(`[pd-key] ${r.reason}`);
    if (r.fix) out(`Fix: ${r.fix}`);
  }
  return exitOf(r);
}

if (isEntrypoint(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`[pd-key] error: ${e?.message ?? e}`);
      process.exitCode = 1;
    },
  );
}
