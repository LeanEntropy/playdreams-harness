// pd-key — sign in to PlayDreams and manage your PD key (the one PLAYDREAMS_MCP_TOKEN for every
// hosted service). Argv parsing, output and exit codes only; the logic is lib/pd-key-login.mjs.
// No output ever carries a key, only its key_id. Run with --help for the command list.
import "./lib/script-run.mjs";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnCmdDetached, spawnSyncCmd } from "./lib/env-child.mjs";
import { connectPoll } from "./lib/pd-key-connect.mjs";
import { detectLogin } from "./lib/pd-key-detect.mjs";
import { keyFileOverrideNote, keyFilePath } from "./lib/pd-key-file.mjs";
import { GH_CONSENT, ghDisabled, ghLoggedIn } from "./lib/pd-key-gh.mjs";
import {
  APPROVE_LINE,
  ensure,
  loginInteractive,
  loginStart,
  loginWait,
  rotate,
  status,
} from "./lib/pd-key-login.mjs";
import { signInStep, signOut } from "./lib/pd-key-signin.mjs";

export const HELP = [
  "  pd-key.mjs connect [--allow-gh] [--no-browser] [--switch] [--json]   gh, then SSH, then the browser",
  "  pd-key.mjs connect --wait [--json]                      finish a connect in progress",
  "  pd-key.mjs connect --github-device [--github <u>]       GitHub device-code fallback",
  "  pd-key.mjs login --github <u> [--invite <c>]",
  "  pd-key.mjs login --github <u> --start [--invite <c>]",
  "  pd-key.mjs login --wait",
  "  pd-key.mjs ensure [--github <u>]",
  "  pd-key.mjs detect-login",
  "  pd-key.mjs status [--json]",
  "  pd-key.mjs rotate",
  "  pd-key.mjs logout                                       sign out of this device",
  "  pd-key.mjs --help    show this usage",
];

const VALUED = new Set(["--github", "--invite", "--root"]);
export function parseArgs(argv) {
  const out = { cmd: null, flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUED.has(a)) out.flags[a.slice(2)] = argv[++i];
    else if (a.startsWith("--")) out.flags[a.slice(2)] = true;
    else if (!out.cmd) out.cmd = a;
  }
  return out;
}

// Test children only: canned ssh-add / ssh-keygen answers, so a test never touches a real SSH key.
function fakeSshRun(env) {
  if (env.PLAYDREAMS_TEST_CHILD !== "1" || !env.PLAYDREAMS_PD_KEY_FAKE_SSH) return undefined;
  const spec = JSON.parse(env.PLAYDREAMS_PD_KEY_FAKE_SSH);
  return (cmd, args) => {
    if (cmd === "ssh-add" && spec.agent) return { status: 0, stdout: spec.agent.join("\n") };
    if (cmd === "ssh-add") return { status: 2, stdout: "", stderr: "no agent" };
    if (cmd === "ssh-keygen" && spec.sign !== false) {
      writeFileSync(`${args.at(-1)}.sig`, "SIG");
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "failed" };
  };
}

// An injected or fake `run` stands in for gh / ssh / git only: the key file's ACL (icacls) is
// always the real one, so a fake can never make a key file look locked down.
const ICACLS_OPTS = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 };
const realAcl = (run) =>
  run &&
  ((cmd, args, opts) =>
    cmd === "icacls" ? spawnSyncCmd(cmd, args, ICACLS_OPTS) : run(cmd, args, opts));

const SAFE_URL = /^https:\/\/[A-Za-z0-9._~:/?#[\]@!$'()*+,;=%-]+$/;
function openBrowser(url) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawnCmdDetached(cmd, args, { stdio: "ignore" }).unref();
}

const pendingLine = (r) => `[pd-key] pending: ${APPROVE_LINE} ${r.url} ${r.code}`;
const connectLine = (r) =>
  r.mode === "loopback"
    ? `[pd-key] pending: finish signing in in your browser: ${r.url}`
    : `[pd-key] pending: open ${r.url} on any device, enter ${r.code}, then Approve`;
const CONNECT_WAIT_MS = 300000;
const okLine = (cmd, r) => {
  if (cmd === "ensure" && !r.method) return `[pd-key] ok: key ${r.key_id} from ${r.source}`;
  if (cmd === "rotate")
    return `[pd-key] ok: rotated — new key ${r.key_id} on every machine at next sign-in`;
  if (cmd === "logout" && r.shared)
    return "[pd-key] ok: removed the local key file (other machines keep working; use rotate to cut every copy)";
  if (cmd === "logout") return "[pd-key] ok: signed out of this device";
  if (cmd === "connect" && r.method !== "device") {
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
  if (r.reason === "needs-identity") return 4;
  if (r.reason === "missing-github") return 2;
  return 1;
};

// gh consent: `--allow-gh` (the agent passes it only after the user agreed), or a yes at an
// interactive prompt showing GH_CONSENT. Otherwise the consent line is printed and gh is skipped.
// Asked only when gh is installed and logged in (a local check that never reads the token).
async function ghConsent(flags, { env, run, err, ask }) {
  if (flags["allow-gh"] === true) return true;
  if (ghDisabled(env) || !ghLoggedIn({ env, ...(run ? { run } : {}) })) return false;
  if (ask) return (await ask(`${GH_CONSENT} Use it? [y/N] `)) === true;
  err(`[pd-key] note: ${GH_CONSENT} Skipped: re-run with --allow-gh to use it.`);
  return false;
}
const ttyAsk = (q) =>
  new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(q, (a) => {
      rl.close();
      done(/^y(es)?$/i.test(a.trim()));
    });
  });

// connect: silent gh → SSH → browser (lib/pd-key-signin.mjs), then holds the loopback listener and
// waits up to 5 minutes. Approve mode with --json returns the code at once (the user must see it);
// `--wait` resumes, re-binding the recorded port. `--github-device` is the GitHub device-code flow.
async function connect(flags, o) {
  const { root, env, keyFile, run, fetchFn, login, injectedRun, noBrowser, out, err } = o;
  const poll = () => connectPoll({ keyFile, root, env, run, fetchFn, budgetMs: CONNECT_WAIT_MS });
  if (flags["github-device"]) {
    const who = login ?? (await detectLogin({ run: injectedRun, root }))?.login;
    if (!who) return { ok: false, reason: "needs-identity", notes: [], lines: [] };
    const openB = noBrowser ? () => {} : openBrowser;
    return loginInteractive({
      ...o,
      login: who,
      openBrowser: openB,
      onPending: (p) => out(pendingLine(p)),
    });
  }
  if (flags.wait) return poll();
  const noB = flags["no-browser"] === true;
  const r = await signInStep({
    root,
    env,
    keyFile,
    run,
    fetchFn,
    login,
    restart: true,
    noBrowser: noB,
    switchAccount: flags.switch === true,
    consentGh: flags.switch === true ? false : await ghConsent(flags, o),
  });
  if (r.reason !== "pending" || (flags.json && r.mode === "approve")) return r;
  for (const n of r.notes ?? []) err(n);
  if (r.mode === "loopback" && !noBrowser && SAFE_URL.test(String(r.url))) openBrowser(r.url);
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
    ask: injectedAsk,
  } = {},
) {
  const { cmd, flags } = parseArgs(argv);
  if (argv.includes("--help") || argv.includes("-h") || cmd === "help" || !cmd) {
    for (const l of HELP) out(l);
    return cmd || argv.length ? 0 : 2;
  }
  const root = flags.root
    ? resolve(flags.root)
    : resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (cmd === "detect-login") {
    const hit = await detectLogin({ run: injectedRun, root });
    out(hit ? JSON.stringify(hit) : "none");
    return 0;
  }
  const note = keyFileOverrideNote(env);
  if (note) err(note);
  const keyFile = keyFilePath({ env });
  const run = realAcl(injectedRun ?? fakeSshRun(env)); // undefined: the real ssh-add / ssh-keygen / icacls
  const login = typeof flags.github === "string" ? flags.github : undefined;
  const invite = typeof flags.invite === "string" ? flags.invite : undefined;
  const base = { root, env, keyFile, run, fetchFn, login, invite };
  const noBrowser = env.PLAYDREAMS_TEST_CHILD === "1";

  let r;
  if (cmd === "login" && flags.wait) r = await loginWait(base);
  else if (cmd === "login" && flags.start) r = await loginStart(base);
  else if (cmd === "login") {
    r = await loginInteractive({
      ...base,
      openBrowser: noBrowser ? () => {} : openBrowser,
      onPending: (p) => {
        for (const n of p.notes) err(n);
        p.notes.length = 0;
        out(pendingLine(p));
      },
    });
  } else if (cmd === "ensure") r = await ensure(base);
  else if (cmd === "status") r = await status(base);
  else if (cmd === "rotate") r = await rotate(base);
  else if (cmd === "logout") r = await signOut(base);
  else if (cmd === "connect") {
    // Interactive yes for gh only on a real terminal, never with --json or in a test child.
    const tty = process.stdin.isTTY && !flags.json && env.PLAYDREAMS_TEST_CHILD !== "1";
    const ask = injectedAsk ?? (tty ? ttyAsk : undefined);
    r = await connect(flags, { ...base, injectedRun, noBrowser, out, err, ask });
  } else {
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
  } else if (r.reason === "pending" && cmd === "login" && !flags.start && !flags.wait) {
    // the interactive login ran out of its wait budget: a failure, with the way to resume
    out("[pd-key] pending");
    out("Fix: Approve the code in your browser, then run: pd-key.mjs login --wait");
    return 1;
  } else if (r.reason === "pending" && cmd === "connect" && !flags["github-device"]) {
    out(r.url ? connectLine(r) : "[pd-key] pending");
    out("Fix: finish in the browser, then run: pd-key.mjs connect --wait");
  } else if (r.reason === "pending") {
    out(r.url ? pendingLine(r) : "[pd-key] pending");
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
