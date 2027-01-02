// @policy-test
// PD-key sign-in is WEBSITE-ONLY (owner decision 2026-12-22): the user opens the PlayDreams connect
// page and picks Google or GitHub; nothing from this machine's GitHub CLI, git credentials or SSH
// login is read or sent. This scans every tracked code file under .playdreams/ (shipped code, tests,
// helpers and the Studio's browser assets, HTML included) plus the canonical skill, command, persona
// and doctrine Markdown, and fails on any trace of a local GitHub/SSH credential read: the GitHub
// CLI's token, login or auth status (`gh auth token|status`, `gh api user`), `git credential fill`,
// a GITHUB_TOKEN / GH_TOKEN read, `ssh-add`, an SSH signature (`ssh-keygen -Y sign`, `ssh -T
// git@github.com`), a GitHub `.keys` lookup, or a request to a retired pd-auth login endpoint
// (/v1/login/gh, /v1/login/ssh, /v1/login/challenge, /v1/login/start, /v1/login/poll). Each file is
// scanned whole, so an argv array split over lines is caught too. The one exception is ALLOW: the
// harness update check's GitHub-only access, by exact file and purpose.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "./paths.mjs";

const ROOT = resolve(HARNESS_ROOT);
const SELF = ".playdreams/scripts/pd-key-website-only.test.mjs";
const CODE_EXT = /\.(mjs|cjs|js|ts|mts|py|sh|ps1|json|html|htm)$/;
// The canonical instruction Markdown an agent follows: skills, commands, personas, doctrine.
const DOC_SCOPE =
  /^(?:\.playdreams\/(?:skills|personas|procedures|agent-extensions|engines\/[^/]+\/(?:commands|agent-extensions)|profiles\/[^/]+\/commands)\/.*|\.playdreams\/harness-doctrine|\.playdreams\/commands\/[^/]+)\.(?:md|tmpl|md\.tmpl)$/;
const Q = "[\"'`]";
const SEP = `${Q}?\\s*,?\\s*${Q}?`;
const W = "\\s*,\\s*"; // an argv separator; \s spans lines, so a multi-line array still matches

export const RETIRED = [
  ["gh CLI token", /\bgh\s+auth\s+(?:token|status)\b/],
  ["gh CLI token", new RegExp(`${Q}auth${Q}${W}${Q}(?:token|status)${Q}`)],
  ["gh CLI login", new RegExp(`${Q}api${Q}${W}${Q}user${Q}`)],
  ["gh CLI login", /\bgh\s+api\s+user\b/],
  ["git credential", /\bcredential\s+fill\b/],
  ["git credential", new RegExp(`${Q}credential${Q}${W}${Q}fill${Q}`)],
  [
    "GitHub token env",
    /(?:\benv\s*(?:\.\s*|\[\s*["'`])|\$env:|\$\{?)(?:GITHUB_TOKEN|GH_TOKEN)\b|\{[^}]*\b(?:GITHUB_TOKEN|GH_TOKEN)\b[^}]*\}\s*=\s*(?:process\.)?env\b/,
  ],
  ["SSH agent keys", /\bssh-add\s+-[lL]\b|["'`]ssh-add["'`]\s*,\s*\[\s*["'`]-[lL]/],
  ["SSH signature", new RegExp(`ssh-keygen${SEP}.*-Y${SEP}sign`)],
  ["SSH GitHub greeting", new RegExp(`${Q}-T${Q}.*git@github\\.com|\\bssh\\s+-T\\b`)],
  ["GitHub .keys lookup", /github\.com\/[^"'`\s]*\.keys\b|\.keys`/],
  ["retired login endpoint", /\/v1\/login\/(gh|ssh|challenge|start|poll)\b/],
];

// The only allowed hits: the harness update check reads a GitHub token for a source explicitly
// marked `"private": true`, and sends it to api.github.com only (never PlayDreams, never sign-in).
export const ALLOW = Object.freeze([
  {
    file: ".playdreams/scripts/update-check.mjs",
    what: ["GitHub token env", "git credential"],
    purpose: "update check: GitHub-only access to an explicitly private update source",
  },
]);

/** Every hit in `text`, whole-file: [{ line, what }]. Comments count too: nothing may point back. */
export function scan(text) {
  const hits = [];
  const seen = new Set();
  const lineAt = (i) => text.slice(0, i).split("\n").length;
  for (const [what, re] of RETIRED) {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) {
      const line = lineAt(m.index);
      if (seen.has(`${line} ${what}`)) continue;
      seen.add(`${line} ${what}`);
      hits.push({ line, what });
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}

const allowed = (file, what) => ALLOW.some((a) => a.file === file && a.what.includes(what));

const tracked = () =>
  execFileSync("git", ["ls-files", "-z", "--", ".playdreams", ".playdreams/commands"], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  })
    .split("\0")
    .filter((f) => f && f !== SELF && !f.startsWith(".playdreams/var/"))
    .filter((f) => (f.startsWith(".playdreams/") && CODE_EXT.test(f)) || DOC_SCOPE.test(f));

test("the scanner catches each retired method and passes the website flow", () => {
  const bad = [
    'run("gh", ["auth", "token", "--hostname", "github.com"])',
    "spawnSync('gh', ['api', 'user', '--jq', '.login'])",
    "the gh auth token is read once",
    'call(run, ["auth", "token", "--hostname", "github.com"], env)',
    'run("ssh-keygen", ["-Y", "sign", "-n", "pd-auth", "-f", key])',
    'call("ssh", ["-T", "-o", "BatchMode=yes", "git@github.com"])',
    'fetch("https://github.com/alice.keys")',
    'authRequest("/v1/login/gh", { method: "POST" })',
    'authRequest("/v1/login/ssh", { method: "POST" })',
    'authRequest("/v1/login/challenge", {})',
    'authRequest("/v1/login/start", {})',
    'authRequest("/v1/login/poll", {})',
    // sol S4: the near misses the line scanner let through
    "run `gh auth status` to see who is signed in",
    'spawnSync("gh", ["auth", "status", "--show-token"])',
    'execFileSync("git", ["credential", "fill"], { input, windowsHide: true })',
    "printf 'host=github.com\\n' | git credential fill",
    "const t = process.env.GITHUB_TOKEN;",
    'const t = env["GH_TOKEN"] || "";',
    "const { GITHUB_TOKEN } = process.env;",
    "Write-Host $env:GH_TOKEN",
    'curl -H "Authorization: Bearer $GITHUB_TOKEN"',
    'spawnSync("ssh-add", ["-L"])',
    "ssh-add -L | head -1",
    'run(\n  "gh",\n  [\n    "auth",\n    "token",\n  ],\n)',
    'spawnSync("gh", [\n  "api",\n  "user",\n])',
    'git(["credential",\n  "fill"])',
    '<script>fetch("/v1/login/gh")</script>',
  ];
  for (const b of bad) assert.equal(scan(b).length, 1, b);
  const good = [
    'authRequest("/v1/connect/start", { method: "POST", body })',
    'authRequest("/v1/connect/claim", { method: "POST", body, key })',
    'authRequest("/v1/whoami", { key })',
    'const PROVIDER = { google: "Google", github: "GitHub" };',
    "Sign in free with Google or GitHub: pd-key.mjs connect",
    'run("git", ["config", "--get", "user.name"])',
    'const SCRUB = ["GITHUB_TOKEN", "GH_TOKEN"]; // never passed to a child',
    'const READ_VERBS = words("cat openssl ssh-keygen ssh-add keytool");',
    'run("gh", ["auth", "login"])',
    'run("git", ["fetch", "origin"])',
  ];
  for (const g of good) assert.deepEqual(scan(g), [], g);
});

test("a multi-line hit reports the line it starts on", () => {
  assert.deepEqual(scan('a\nrun("gh", [\n  "auth",\n  "token"])'), [
    { line: 3, what: "gh CLI token" },
  ]);
});

test("the scan covers the canonical Markdown and the Studio browser assets", () => {
  const files = new Set(tracked());
  for (const f of [
    ".playdreams/agent-extensions/_pd-key-setup.md",
    ".playdreams/commands/playdreams-keys.md",
    ".playdreams/harness-doctrine.md",
    ".playdreams/scripts/sprite-studio-assets/settings-pd-signin.js",
  ])
    assert.ok(files.has(f), `${f} is scanned`);
  assert.ok(
    [...files].some((f) => f.startsWith(".playdreams/commands/") && f.endsWith(".md")),
    "canonical commands are scanned",
  );
  assert.ok(
    [...files].some((f) => /\.html?$/.test(f)),
    "HTML browser surfaces are scanned",
  );
});

test("the allowlist is exact: each entry is a real file that still needs it", () => {
  for (const a of ALLOW) {
    const hits = scan(readFileSync(join(ROOT, a.file), "utf8")).map((h) => h.what);
    for (const w of a.what) assert.ok(hits.includes(w), `${a.file}: ${w} is no longer needed`);
    assert.ok(a.purpose.length > 20, `${a.file}: says why`);
  }
  assert.equal(allowed(".playdreams/scripts/pd-key.mjs", "GitHub token env"), false);
  assert.equal(allowed(".playdreams/scripts/update-check.mjs", "gh CLI token"), false);
});

test("no tracked harness code or instruction reads a GitHub CLI, git or SSH credential", () => {
  const files = tracked();
  assert.ok(files.length > 500, `the scan sees the harness (${files.length} files)`);
  const found = [];
  for (const f of files) {
    for (const h of scan(readFileSync(join(ROOT, f), "utf8")))
      if (!allowed(f, h.what)) found.push(`${f}:${h.line} ${h.what}`);
  }
  assert.deepEqual(found, [], "sign-in is website-only: remove the credential read");
});
