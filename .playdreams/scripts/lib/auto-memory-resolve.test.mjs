// Where Claude Code's auto-memory lives for this project, and how sure we are. Fail closed: a
// guess is never promoted to a directory.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gitRootNoSpawn, projectSlug, resolveAutoMemory, STATES } from "./auto-memory-resolve.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const mk = (p) => {
  mkdirSync(p, { recursive: true });
  return p;
};
const put = (p, v) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v));
};
const world = () => ({ home: makeTempDir("pd-am-home-"), root: makeTempDir("pd-am-root-") });

test("projectSlug: every non-alphanumeric character becomes a dash", () => {
  assert.equal(projectSlug("C:\\projects\\studio\\play-dreams"), "C--projects-studio-play-dreams");
  assert.equal(projectSlug("/home/u/my proj"), "-home-u-my-proj");
});

test("confirmed: PLAYDREAMS_AUTO_MEMORY_DIR names an existing absolute directory", () => {
  const { home, root } = world();
  const dir = mk(join(home, "mem"));
  const r = resolveAutoMemory({ root, homedir: home, env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } });
  assert.equal(r.state, STATES.confirmed);
  assert.equal(r.dir, dir);
});

test("confirmed: the env entry in .claude/settings.local.json counts without a process env", () => {
  const { home, root } = world();
  const dir = mk(join(home, "mem"));
  put(join(root, ".claude", "settings.local.json"), { env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } });
  assert.equal(resolveAutoMemory({ root, homedir: home, env: {} }).state, STATES.confirmed);
});

test("a set but unusable confirmed value is unverifiable, never a fallback guess", () => {
  const { home, root } = world();
  mk(join(home, ".claude", "projects", projectSlug(root), "memory")); // would resolve as derived
  put(join(home, "a-file"), "x");
  const cases = [
    ["relative/mem", "not an absolute path"],
    [join(home, "nope"), "missing"],
    [join(home, "a-file"), "not a directory"],
  ];
  for (const [v, why] of cases) {
    const r = resolveAutoMemory({ root, homedir: home, env: { PLAYDREAMS_AUTO_MEMORY_DIR: v } });
    assert.equal(r.state, STATES.unverifiable);
    assert.equal(r.dir, null);
    assert.equal(r.misconfigured, why);
  }
});

test("a non-string confirmed value in settings.local.json is malformed", () => {
  const { home, root } = world();
  put(join(root, ".claude", "settings.local.json"), { env: { PLAYDREAMS_AUTO_MEMORY_DIR: 42 } });
  const r = resolveAutoMemory({ root, homedir: home, env: {} });
  assert.equal(r.state, STATES.unverifiable);
  assert.equal(r.misconfigured, "not a string");
});

test("unset is not misconfigured, whatever else fails to resolve", () => {
  const { home, root } = world();
  const r = resolveAutoMemory({ root, homedir: home, env: {} });
  assert.equal(r.state, STATES.unverifiable);
  assert.equal(r.misconfigured, null);
});

test("candidate (settings): autoMemoryDirectory with ~/ expands against home", () => {
  const { home, root } = world();
  mk(join(home, "am"));
  put(join(home, ".claude", "settings.json"), { autoMemoryDirectory: "~/am" });
  const r = resolveAutoMemory({ root, homedir: home, env: {} });
  assert.equal(r.state, STATES.settings);
  assert.equal(r.dir, join(home, "am"));
});

test("candidate (settings): a relative autoMemoryDirectory is unverifiable", () => {
  const { home, root } = world();
  put(join(root, ".claude", "settings.json"), { autoMemoryDirectory: "mem" });
  assert.equal(resolveAutoMemory({ root, homedir: home, env: {} }).state, STATES.unverifiable);
});

test("candidate (derived): CLAUDE_CONFIG_DIR + CLAUDE_CODE_PROJECT_DIR_NAME", () => {
  const { home, root } = world();
  const cfg = makeTempDir("pd-am-cfg-");
  const dir = mk(join(cfg, "projects", "named", "memory"));
  const env = { CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_PROJECT_DIR_NAME: "named" };
  const r = resolveAutoMemory({ root, homedir: home, env });
  assert.equal(r.state, STATES.derived);
  assert.equal(r.dir, dir);
});

test("candidate (derived): slug from the git root; a worktree maps to its main checkout", () => {
  const { home } = world();
  const main = makeTempDir("pd-am-main-");
  mk(join(main, ".git", "worktrees", "wt"));
  writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
  const wt = mk(join(main, ".worktrees", "wt"));
  writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
  const sub = mk(join(wt, "deep", "er"));
  assert.equal(gitRootNoSpawn(sub), main);
  const dir = mk(join(home, ".claude", "projects", projectSlug(main), "memory"));
  assert.equal(resolveAutoMemory({ root: sub, homedir: home, env: {} }).dir, dir);
});

test("candidate (derived): a non-git dir uses its own path; an absent dir is unverifiable", () => {
  const { home, root } = world();
  assert.equal(gitRootNoSpawn(root), null);
  assert.equal(resolveAutoMemory({ root, homedir: home, env: {} }).state, STATES.unverifiable);
  mk(join(home, ".claude", "projects", projectSlug(root), "memory"));
  assert.equal(resolveAutoMemory({ root, homedir: home, env: {} }).state, STATES.derived);
});

test("disabled: by env and by an autoMemoryEnabled:false setting, even with a confirmed dir", () => {
  const { home, root } = world();
  const dir = mk(join(home, "mem"));
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", PLAYDREAMS_AUTO_MEMORY_DIR: dir };
  assert.equal(resolveAutoMemory({ root, homedir: home, env }).state, STATES.disabled);
  put(join(root, ".claude", "settings.json"), { autoMemoryEnabled: false });
  const r = resolveAutoMemory({ root, homedir: home, env: { PLAYDREAMS_AUTO_MEMORY_DIR: dir } });
  assert.equal(r.state, STATES.disabled);
  assert.equal(r.dir, null);
});

test("a malformed settings file is reduced to a label; no content leaves the parser", () => {
  const { home, root } = world();
  put(join(root, ".claude", "settings.json"), '{"apiKey":"SECRET-TOKEN-123", broken');
  const r = resolveAutoMemory({ root, homedir: home, env: {} });
  assert.ok(r.notes.includes("settings unreadable: project"));
  assert.ok(!JSON.stringify(r).includes("SECRET-TOKEN-123"));
});
