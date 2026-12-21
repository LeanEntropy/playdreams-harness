// SessionStart repo checks: the [harness-dev] dev-doc pointer and the .githooks self-install.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  devDocLine,
  gitHooksLine,
  hooksPathOk,
  httpMcpTokenVars,
  locateGitConfig,
  mcpTokenLine,
  readHooksPath,
} from "./session-repo-checks.mjs";

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "session-dispatch.mjs");
const NO_ENV = {};

function withTmp(fn) {
  const tmp = makeTempDir("session-repo-");
  try {
    return fn(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// A minimal checkout: .git/config with the given body, optional .githooks/.
function repo(tmp, configBody, { hooks = true } = {}) {
  mkdirSync(join(tmp, ".git"), { recursive: true });
  writeFileSync(join(tmp, ".git", "config"), configBody);
  if (hooks) mkdirSync(join(tmp, ".githooks"), { recursive: true });
}

// Marks a checkout as the harness dev repo (the same file devDocLine keys on).
function devDoc(dir) {
  mkdirSync(join(dir, "harness-dev"), { recursive: true });
  writeFileSync(join(dir, "harness-dev", "_harness-dev.md"), "# dev\n");
}

const opts = (tmp, calls, extra = {}) => ({
  home: join(tmp, "no-home"),
  env: NO_ENV,
  setHooksPath: (root) => calls.push(root),
  ...extra,
});

test("devDocLine: prints with harness-dev/_harness-dev.md, silent without", () =>
  withTmp((tmp) => {
    assert.equal(devDocLine(tmp), null);
    mkdirSync(join(tmp, "harness-dev"));
    writeFileSync(join(tmp, "harness-dev", "_harness-dev.md"), "# dev\n");
    const line = devDocLine(tmp);
    assert.match(line, /^\[harness-dev\] /);
    assert.match(line, /harness-dev\/_harness-dev\.md/);
    assert.match(line, /node harness-dev\/scripts\/test-run\.mjs/);
  }));

test("readHooksPath: core section only, last wins, quotes and escapes", () => {
  assert.equal(readHooksPath("[core]\n\tbare = false\n"), null);
  assert.equal(
    readHooksPath('[alias]\n\thooksPath = x\n[core]\n\tHooksPath = ".githooks"\n'),
    ".githooks",
  );
  assert.equal(readHooksPath("[core]\nhooksPath = a\n[core]\nhookspath = b ; note\n"), "b");
  assert.equal(readHooksPath("[core]\n\thooksPath = C:\\\\r\\\\.githooks\n"), "C:\\r\\.githooks");
});

test("hooksPathOk: relative, absolute to root, absolute to the main checkout from a worktree", () => {
  const root = join("/x", "wt");
  const common = join("/x", "main", ".git");
  assert.ok(hooksPathOk(".githooks", root, common));
  assert.ok(hooksPathOk("./.githooks/", root, common));
  assert.ok(hooksPathOk(join(root, ".githooks"), root, common));
  assert.ok(hooksPathOk(join("/x", "main", ".githooks"), root, common));
  assert.ok(!hooksPathOk(".husky", root, common));
  assert.ok(!hooksPathOk(null, root, common));
});

test("gitHooksLine: unset in the dev repo -> sets it once and says so", () =>
  withTmp((tmp) => {
    repo(tmp, "[core]\n\tbare = false\n");
    devDoc(tmp);
    const calls = [];
    assert.match(gitHooksLine(tmp, opts(tmp, calls)), /set core\.hooksPath=\.githooks/);
    assert.deepEqual(calls, [tmp]);
  }));

test("gitHooksLine: unset outside the dev repo -> warn with the opt-in command, never set", () =>
  withTmp((tmp) => {
    repo(tmp, "[core]\n\tbare = false\n");
    const calls = [];
    const line = gitHooksLine(tmp, opts(tmp, calls));
    assert.match(line, /not enabled/);
    assert.match(line, /git config core\.hooksPath \.githooks/);
    assert.deepEqual(calls, []);
  }));

test("gitHooksLine: already .githooks (relative or absolute) -> silent, no spawn", () =>
  withTmp((tmp) => {
    repo(tmp, "[core]\n\thooksPath = .githooks\n");
    const calls = [];
    assert.equal(gitHooksLine(tmp, opts(tmp, calls)), null);
    const abs = join(tmp, ".githooks").replace(/\\/g, "\\\\");
    writeFileSync(join(tmp, ".git", "config"), `[core]\n\thooksPath = ${abs}\n`);
    assert.equal(gitHooksLine(tmp, opts(tmp, calls)), null);
    assert.deepEqual(calls, []);
  }));

test("gitHooksLine: a different local or global hooksPath -> warn, never overwrite", () =>
  withTmp((tmp) => {
    repo(tmp, "[core]\n\thooksPath = .husky\n");
    const calls = [];
    assert.match(gitHooksLine(tmp, opts(tmp, calls)), /"\.husky", not \.githooks.*NOT running/);
    writeFileSync(join(tmp, ".git", "config"), "[core]\n");
    const home = join(tmp, "home");
    mkdirSync(home);
    writeFileSync(join(home, ".gitconfig"), "[core]\n\thooksPath = ~/hooks\n");
    assert.match(gitHooksLine(tmp, opts(tmp, calls, { home })), /global core\.hooksPath/);
    assert.deepEqual(calls, []);
  }));

test("gitHooksLine: silent without .githooks/, without .git, or when disabled", () =>
  withTmp((tmp) => {
    const calls = [];
    assert.equal(gitHooksLine(tmp, opts(tmp, calls)), null); // no .git, no .githooks
    repo(tmp, "[core]\n", { hooks: false });
    assert.equal(gitHooksLine(tmp, opts(tmp, calls)), null); // game project: no .githooks
    mkdirSync(join(tmp, ".githooks"));
    const off = { env: { HARNESS_GITHOOKS_AUTOSET: "0" } };
    assert.equal(gitHooksLine(tmp, opts(tmp, calls, off)), null);
    assert.deepEqual(calls, []);
  }));

test("worktree: .git is a file; the shared config in the common dir is read", () =>
  withTmp((tmp) => {
    const main = join(tmp, "main");
    const wt = join(tmp, "wt");
    const wtGit = join(main, ".git", "worktrees", "wt");
    mkdirSync(wtGit, { recursive: true });
    mkdirSync(join(wt, ".githooks"), { recursive: true });
    writeFileSync(join(main, ".git", "config"), "[core]\n\tbare = false\n");
    writeFileSync(join(wtGit, "commondir"), "../..\n");
    writeFileSync(join(wt, ".git"), `gitdir: ${wtGit}\n`);
    devDoc(wt);
    const loc = locateGitConfig(wt);
    assert.equal(loc.config, join(main, ".git", "config"));
    const calls = [];
    assert.match(gitHooksLine(wt, opts(tmp, calls)), /set core\.hooksPath/);
    writeFileSync(join(main, ".git", "config"), "[core]\n\thooksPath = .githooks\n");
    assert.equal(gitHooksLine(wt, opts(tmp, calls)), null);
    assert.equal(calls.length, 1);
  }));

function dispatch(cwd) {
  return spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    cwd,
    input: "{}",
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: cwd,
      HARNESS_ENGINE_AUTORECONCILE: "false",
      HARNESS_TELEMETRY_AUTOSEND: "false",
      GIT_CONFIG_GLOBAL: join(cwd, "no-global"),
      HARNESS_GITHOOKS_AUTOSET: "",
    },
  });
}

test("real git: the dispatcher sets core.hooksPath in a fresh clone and prints both lines", () =>
  withTmp((tmp) => {
    const init = spawnSync("git", ["init", "-q", tmp], { windowsHide: true, encoding: "utf8" });
    if (init.status !== 0) return; // no git on this box — the unit tests above still prove the logic
    mkdirSync(join(tmp, ".githooks"));
    devDoc(tmp);
    const r = dispatch(tmp);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /\[harness-dev\] developing the harness/);
    assert.match(r.stdout, /\[githooks\] set core\.hooksPath=\.githooks/);
    assert.equal(readHooksPath(readFileSync(join(tmp, ".git", "config"), "utf8")), ".githooks");
  }));

test("real git: a non-dev repo with a planted .githooks/ only warns; .git/config is untouched", () =>
  withTmp((tmp) => {
    const init = spawnSync("git", ["init", "-q", tmp], { windowsHide: true, encoding: "utf8" });
    if (init.status !== 0) return; // no git on this box
    mkdirSync(join(tmp, ".githooks"));
    writeFileSync(join(tmp, ".githooks", "pre-commit"), "#!/bin/sh\nexit 0\n");
    const before = readFileSync(join(tmp, ".git", "config"), "utf8");
    const r = dispatch(tmp);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /\[githooks\] .*not enabled.*git config core\.hooksPath \.githooks/);
    assert.doesNotMatch(r.stdout, /\[harness-dev\]/);
    assert.equal(readFileSync(join(tmp, ".git", "config"), "utf8"), before);
  }));

// A25: HTTP MCP servers read `${VAR}` in headers from the OS env only (never the project env file
// or settings env), so one unset token var takes every server that names it down together.
// `${VAR}` spelled through ref() so the fixture is not mistaken for a template literal.
const ref = (v) => ["$", "{", v, "}"].join("");
const MCP = {
  mcpServers: {
    "pd-asset-bank": {
      type: "http",
      url: "https://a.example",
      headers: { Authorization: `Bearer ${ref("PLAYDREAMS_MCP_TOKEN")}` },
    },
    "pd-code-templates": {
      type: "http",
      url: "https://t.example",
      headers: { Authorization: `Bearer ${ref("PLAYDREAMS_TEMPLATES_TOKEN")}` },
    },
    local: { type: "stdio", command: "node", env: { X: ref("STDIO_ONLY") } },
  },
};

test("httpMcpTokenVars lists the token vars of http servers only", () => {
  assert.deepEqual(httpMcpTokenVars(MCP), [
    { server: "pd-asset-bank", vars: ["PLAYDREAMS_MCP_TOKEN"] },
    { server: "pd-code-templates", vars: ["PLAYDREAMS_TEMPLATES_TOKEN"] },
  ]);
  assert.deepEqual(httpMcpTokenVars({}), []);
});

test("mcpTokenLine: silent when every token var is in the OS env, or no .mcp.json", () =>
  withTmp((tmp) => {
    assert.equal(mcpTokenLine(tmp, {}), null, "no .mcp.json");
    writeFileSync(join(tmp, ".mcp.json"), JSON.stringify(MCP));
    const env = { PLAYDREAMS_MCP_TOKEN: "a", PLAYDREAMS_TEMPLATES_TOKEN: "b" };
    assert.equal(mcpTokenLine(tmp, env), null);
  }));

test("mcpTokenLine names the unset vars, their servers, the shared cause and the fix", () =>
  withTmp((tmp) => {
    writeFileSync(join(tmp, ".mcp.json"), JSON.stringify(MCP));
    const line = mcpTokenLine(tmp, { PLAYDREAMS_MCP_TOKEN: "a" });
    assert.match(line, /^\[mcp\]/);
    assert.match(line, /PLAYDREAMS_TEMPLATES_TOKEN \(pd-code-templates\)/);
    assert.doesNotMatch(line, /PLAYDREAMS_MCP_TOKEN/);
    assert.match(line, /OS environment only/);
    assert.match(line, /setx/);
    assert.match(line, /restart Claude Code/);
  }));

test("mcpTokenLine: a headersHelper-served token in the project env file is not flagged", () =>
  withTmp((tmp) => {
    const helper = (v) => `node .playdreams/scripts/mcp-headers.mjs --token ${v}`;
    const mcp = structuredClone(MCP);
    mcp.mcpServers["pd-asset-bank"].headersHelper = helper("PLAYDREAMS_MCP_TOKEN");
    mcp.mcpServers["pd-code-templates"].headersHelper = helper("PLAYDREAMS_TEMPLATES_TOKEN");
    writeFileSync(join(tmp, ".mcp.json"), JSON.stringify(mcp));
    writeFileSync(join(tmp, [".", "env"].join("")), "PLAYDREAMS_MCP_TOKEN=file-only\n");
    const line = mcpTokenLine(tmp, {});
    assert.doesNotMatch(line, /PLAYDREAMS_MCP_TOKEN/, "served from the env file by the helper");
    assert.match(line, /PLAYDREAMS_TEMPLATES_TOKEN \(pd-code-templates\)/, "in no layer at all");
    assert.match(line, /add the token to \.env/);
  }));

test("mcpTokenLine flags a var set only through settings env (hooks see it, MCP does not)", () =>
  withTmp((tmp) => {
    writeFileSync(join(tmp, ".mcp.json"), JSON.stringify(MCP));
    mkdirSync(join(tmp, ".claude"), { recursive: true });
    writeFileSync(
      join(tmp, ".claude", "settings.local.json"),
      JSON.stringify({ env: { PLAYDREAMS_MCP_TOKEN: "a" } }),
    );
    const env = { PLAYDREAMS_MCP_TOKEN: "a", PLAYDREAMS_TEMPLATES_TOKEN: "b" };
    assert.match(mcpTokenLine(tmp, env), /PLAYDREAMS_MCP_TOKEN \(pd-asset-bank\).*settings env/);
  }));
