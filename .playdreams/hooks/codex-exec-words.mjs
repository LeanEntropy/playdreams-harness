// Word tables for codex-exec-analyze.mjs (split out for the line cap): how a codex executable,
// the prefix and wrapper commands, and the diagnostics-only codex subcommands are recognised. Pure.

export const MAX_DEPTH = 6;
export const MAX_WORDS = 200_000;
export const CODEX_NAME =
  /^codex(?:-(?:x86_64|aarch64)[\w.-]*)?(?:\.(?:exe|cmd|bat|ps1|js|mjs|cjs|sh))?$/;
export const CODEX_PKG = /^@openai\/codex(?:@[^/\s]*)?$/;
export const PREFIXES = new Set(
  "command builtin exec nohup time then do else elif if while until ! winpty setsid call & . noglob"
    .split(" ")
    .concat(["sudo", "doas", "nice", "timeout", "stdbuf", "xargs", "wsl", "env", "start"]),
);
// Per prefix command: the flags that take the following word as a value.
export const PREFIX_VALUE = {
  sudo: "-u -g -h -p -C -D -R -T -U --user --group",
  doas: "-u -C",
  env: "-u -C --unset --chdir",
  nice: "-n --adjustment",
  timeout: "-s -k --signal --kill-after",
  stdbuf: "-i -o -e",
  xargs: "-I -n -L -d -P -a -E -s --max-args --delimiter",
  wsl: "-d -u --distribution --user --cd",
  exec: "-a",
};
// Commands that run ANOTHER command found somewhere in their argv (or in a string argument), whose
// flag grammars are too varied to skip precisely. FAIL-CLOSED: any codex word among their
// arguments is judged as a codex launch, and any argument holding a space is scanned as a script.
// (find: only what follows -exec/-execdir/-ok/-okdir.) Ordinary readers — grep, rg, cat, git — are
// not on this list, so `grep codex exec file` stays a mention.
export const EXEC_WRAPPERS = new Set(
  "ionice chrt taskset flock watch script find su runuser unbuffer caffeinate firejail strace ltrace nsenter unshare chroot systemd-run parallel nohup setsid stdbuf nice timeout sudo doas xargs env time command exec".split(
    " ",
  ),
);
export const FIND_EXEC = /^-(?:exec|execdir|ok|okdir)$/;
export const OWNER_ONLY = ["attest", "ceiling"];
// The owner's signed-policy CLI (compat.mjs, harness repo only): only these commands are open to
// agents; every other one signs, publishes or prints a key.
export const COMPAT_READ_ONLY = ["show", "verify"];
// Modules whose exports carry owner authority (signing, publishing, the cost ceiling, attestations):
// inline node code (-e/-p/stdin) naming one is denied.
export const OWNER_MODULES =
  /(?<![\w.-])(?:compat|compat-models|compat-store|compat-sign|release-sign|codex-review-models|codex-models)\.mjs\b/i;
export const takesValue = (b, f) => (PREFIX_VALUE[b] ?? "").split(" ").includes(f);
export const CODEX_VALUE = new Set(
  "-c --config --enable --disable -i --image -m --model -p --profile -s --sandbox -a --ask-for-approval -C --cd --add-dir --local-provider --remote --remote-auth-token-env --color --thread-source --cyber-access-program --output-schema -o --output-last-message".split(
    " ",
  ),
);
export const NODE_VALUE = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--input-type",
]);
export const PS_VALUE =
  /^-(?:ep|ex|executionpolicy|w|windowstyle|o|outputformat|if|inputformat|v|version|wd|workingdirectory|config|configurationname|settingsfile|custompipename)$/i;
export const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "git-bash"]);
export const PWSH = new Set(["powershell", "pwsh"]);

export const base = (t) => String(t).split(/[\\/]/).pop().toLowerCase();
export const bare = (t) => base(t).replace(/\.(?:exe|cmd|bat|com)$/, "");
export const isCodex = (t) => CODEX_NAME.test(base(t)) || CODEX_PKG.test(String(t).toLowerCase());
// A nested shell joins its argument words with spaces and parses the result itself.
export const joinFrom = (ws, i) =>
  ws
    .slice(i)
    .map((w) => w.text)
    .join(" ");

/** Why a codex argv can run a model (a short label), or null for a diagnostic. */
export function codexVerdict(args) {
  const pos = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === "--") break;
    if (/^(?:--help|-h|--version|-V)$/.test(a)) return null;
    if (a.startsWith("-")) {
      if (CODEX_VALUE.has(a)) j++;
      continue;
    }
    pos.push(a.toLowerCase());
  }
  const [a, b] = pos;
  if (!a) return "a bare interactive `codex` start";
  if (["help", "doctor", "completion"].includes(a)) return null;
  if ((a === "debug" && b === "models") || (a === "login" && b === "status")) return null;
  if (a === "features" && b === "list") return null;
  return `\`codex ${a}\``;
}

/** compat.mjs's own positional(): `--x value` pairs dropped, except its two bare flags. */
export function compatCommand(args) {
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) return args[i];
    if (!["--no-publish", "--remote"].includes(args[i])) i++;
  }
  return undefined;
}

// The signing modules. A node argv word or NODE_OPTIONS naming one denies (fail closed).
export const COMPAT_MODULES =
  /(?<![\w.-])(?:compat|compat-models|compat-store|compat-sign|release-sign)\.mjs\b/i;

// Quotes dropped; a `\` read as a path separator (so `scripts\compat.mjs` still names compat.mjs).
// Percent-encoding is decoded and a base64 data: URL's payload read, so a `file:`/`data:` URL
// (`--import=file:///…/compat%2Dsign.mjs`) names the module just the same.
// \xNN and \uNNNN escapes are decoded too (`release\x2dsign.mjs`, final fix-up M2).
const unquote = (v) => {
  let s = String(v ?? "")
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/\\u\{?([0-9a-f]{4,6})\}?/gi, (e, h) =>
      Number.parseInt(h, 16) > 0x10ffff ? e : String.fromCodePoint(Number.parseInt(h, 16)),
    )
    .replace(/["'`]/g, "");
  try {
    s = decodeURIComponent(s);
  } catch {
    /* a stray % */
  }
  const b64 = /data:[^,]*;base64,(\S*)/i.exec(s);
  if (b64) s += ` ${Buffer.from(b64[1], "base64").toString("utf8")}`;
  return s.replaceAll("\\", "/");
};

/** The signing module a node call names in argv or NODE_OPTIONS, or null. */
export function compatModuleNamed(argv, prefixWords, vars) {
  const env = prefixWords.map((w) => w.text).filter((t) => /^node_options=/i.test(t));
  for (const w of [...argv, ...env, vars.get("node_options") ?? ""]) {
    const m = COMPAT_MODULES.exec(unquote(w));
    if (m) return m[0];
  }
  return null;
}

// Package runners; `bun` counts only as `bun x|exec` (else it is a script runner, like node).
export const PKG_RUNNERS = ["npx", "bunx", "pnpx", "npm", "pnpm", "yarn", "bun"];
const LOADER = /^(?:--import|--require|-r|--loader|--experimental-loader)$/;
const LOADER_EQ = /^(?:--import|--require|-r|--loader|--experimental-loader)=(.*)$/s;
const GLOB = /[*?[{]/;
/**
 * FAIL-CLOSED: a node script or --import/--require/-r/--loader value with UNQUOTED glob or brace
 * metachars could expand to any module (`node c*.mjs attest`), so it denies — except under
 * `node --test`, whose argument globs are test files. `words` are the scanned words after `node`.
 */
export function nodeGlob(words, scriptAt) {
  // Only metachars from UNQUOTED spans expand (`"c"*.mjs` does); `bare` holds exactly those.
  const glob = (w) => !!w && GLOB.test(w.bare ?? (w.quoted ? "" : w.text));
  for (let n = 0; n < words.length; n++) {
    if (LOADER_EQ.test(words[n].text) && glob(words[n])) return words[n].text;
    if (LOADER.test(words[n].text) && glob(words[n + 1])) return words[n + 1].text;
  }
  // `--test` exempts the script position only as one of node's own options BEFORE it.
  const test = words.findIndex((w) => w.text === "--test");
  if (test !== -1 && test < scriptAt) return null;
  return glob(words[scriptAt]) ? words[scriptAt].text : null;
}

/**
 * A compat.mjs call: every command but show/verify signs, publishes or prints a key (owner
 * authority). The subcommand is read EXACTLY as compat.mjs reads it (its positional()).
 */
export function compatVerdict(args) {
  const cmd = compatCommand(args);
  return cmd === undefined || COMPAT_READ_ONLY.includes(cmd) ? null : `\`compat.mjs ${cmd}\``;
}

// Only the actual script position gets a read-only exception. release-sign reads argv[2].
export const SIGNING_CLIS = new Map([
  ["compat.mjs", compatVerdict],
  [
    "release-sign.mjs",
    ([cmd]) => (["sign", "print-public"].includes(cmd) ? `\`release-sign.mjs ${cmd}\`` : null),
  ],
]);

// modelsMain drops flags. Any owner word after models counts, even alongside --help.
export function modelOwnerCommand(args) {
  const a = args.map((x) => x.toLowerCase());
  const m = a.indexOf("models");
  return m === -1 ? undefined : a.slice(m + 1).find((x) => OWNER_ONLY.includes(x));
}

const UPDATE_CLI = /^(?:update-harness|engine-switch)\.mjs$/i;
export const unsignedHit = () => ({
  what: "an unsigned harness update",
  owner: true,
  unsignedUpdate: true,
});

export function unsignedUpdate(script, args, from, hits) {
  if (!UPDATE_CLI.test(base(script)) || !args.includes("--allow-unsigned", from)) return false;
  hits.push(unsignedHit());
  return true;
}

// Past the scan limit we only have text. A module name alone carries owner authority,
// while a review command must also name an owner-only models action.
export function unreadable(words, stdin, hits) {
  const raw = unquote(`${joinFrom(words, 0)} ${stdin}`.trim());
  if (raw.includes("--allow-unsigned") && raw.split(/[\s;|&()/]+/).some((w) => UPDATE_CLI.test(w)))
    return void hits.push(unsignedHit());
  const owner =
    OWNER_MODULES.test(raw) ||
    (/\bcodex-review\b/i.test(raw) && !!modelOwnerCommand(raw.split(/[\s;|&()]+/)));
  hits.push({ what: "a command too nested or too long to read", owner });
}

/** bash `export A=1 B=2`: the assignments, as the shell makes them. */
export function exportVars(words, vars) {
  for (const a of words)
    if (/^\w+=/.test(a)) vars.set(a.split("=")[0].toLowerCase(), a.slice(a.indexOf("=") + 1));
}

// import()/require() of anything but one plain string literal: the module name is computed.
const DYNAMIC_LOAD = /\b(?:import|require)\s*\(\s*(?!(["'])[^"'`$+]*\1\s*\))/;

/**
 * Inline code (node -e/-p, stdin) that loads an owner-only module denies, whatever it calls: named
 * as written, or once `+` and spaces are squashed out (`'release-'+'sign.mjs'`), an update CLI
 * named beside `--allow-unsigned`, or a computed import/require naming sign, compat or release (M1, M2).
 */
export function ownerCode(code, hits) {
  const raw = unquote(code);
  const flat = raw.replace(/[+\s]/g, "");
  const m = OWNER_MODULES.exec(raw) ?? OWNER_MODULES.exec(flat);
  if (m) return void hits.push({ what: `inline node code that loads \`${m[0]}\``, owner: true });
  if (/update-harness|engine-switch/i.test(flat) && /allow-unsigned/i.test(flat))
    return void hits.push(unsignedHit());
  if (DYNAMIC_LOAD.test(String(code ?? "")) && /sign|compat|release/i.test(flat))
    hits.push({ what: "inline node code that loads a module by a computed name", owner: true });
}
