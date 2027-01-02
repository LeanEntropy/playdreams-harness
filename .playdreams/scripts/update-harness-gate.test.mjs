// The updater's clean-tree gate: tracked changes block; untracked material blocks only when the
// update would overwrite it; harness runtime state never blocks; a dry run reports the verdict.
// The gate is exercised against REAL `git status` output from a temp repo, and through runUpdate.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { evaluateCleanTree } from "./lib/update-clean-tree.mjs";
import { signFakeSource } from "./lib/update-release-testkit.mjs";
import { runUpdate } from "./update-harness.mjs";

const hash = (t) => createHash("sha256").update(String(t)).digest("hex");
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const git = (root, ...args) =>
  execFileSync("git", args, { windowsHide: true, cwd: root, encoding: "utf8" });

function repo() {
  const root = makeTempDir("update-gate-");
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "config", "commit.gpgsign", "false");
  put(root, "Game/main.gd", "extends Node\n");
  put(root, ".playdreams/var/memory/session-notes.md", "notes\n");
  put(root, ".playdreams/var/lessons/staged.jsonl", "{}\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return root;
}

test("gate (real git): untracked build output, APKs and store staging do not block", () => {
  const root = repo();
  put(root, "build/game.apk", "x".repeat(64));
  put(root, ".playdreams/var/dani/staging/shot-1.png", "png");
  put(root, "notes.txt", "mine");
  const porcelain = git(root, "status", "--porcelain");
  const v = evaluateCleanTree({
    porcelain,
    root,
    hash,
    planWrites: () => [".playdreams/scripts/a.mjs"],
  });
  assert.deepEqual(v.blocking, []);
});

test("gate (real git): an untracked file or dir the update would overwrite blocks, with a reason", () => {
  const root = repo();
  put(root, "AGENTS.md", "my own agents file");
  put(root, ".codex/config.toml", "mine");
  const porcelain = git(root, "status", "--porcelain");
  const v = evaluateCleanTree({
    porcelain,
    root,
    hash,
    planWrites: () => ["AGENTS.md", ".codex/config.toml", ".codex/new-file.toml"],
  });
  assert.deepEqual(
    v.blocking.map((b) => b.path),
    [".codex/", "AGENTS.md"],
  );
  assert.match(
    v.blocking[0].reason,
    /untracked dir .* 1 file\(s\) inside, e\.g\. \.codex\/config\.toml/,
  );
  assert.match(v.blocking[1].reason, /would overwrite or delete it/);
});

test("gate (real git): a new file inside an untracked dir does not block (nothing to lose)", () => {
  const root = repo();
  put(root, ".codex/notes.md", "mine");
  const porcelain = git(root, "status", "--porcelain");
  const v = evaluateCleanTree({ porcelain, root, hash, planWrites: () => [".codex/config.toml"] });
  assert.deepEqual(v.blocking, []);
});

test("gate (real git): a tracked change blocks; harness memory/lessons state never does", () => {
  const root = repo();
  put(root, "Game/main.gd", "extends Node2D\n");
  put(root, ".playdreams/var/memory/session-notes.md", "notes, appended by the hook\n");
  put(root, ".playdreams/var/memory/2026-11-18.md", "daily\n");
  put(root, ".playdreams/var/lessons/staged.jsonl", "{}\n{}\n");
  const porcelain = git(root, "status", "--porcelain");
  let planned = 0;
  const v = evaluateCleanTree({
    porcelain,
    root,
    hash,
    planWrites: () => {
      planned++;
      return [];
    },
  });
  assert.deepEqual(v.blocking, [{ path: "Game/main.gd", reason: "tracked change (M)" }]);
  assert.equal(planned, 0, "no untracked candidate → no dry-run install planned");
});

test("gate: a failing write plan makes every untracked candidate block (fail closed)", () => {
  const root = repo();
  put(root, "x.txt", "mine");
  const porcelain = git(root, "status", "--porcelain");
  const v = evaluateCleanTree({
    porcelain,
    root,
    hash,
    planWrites: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(
    v.blocking.map((b) => b.path),
    ["x.txt"],
  );
});

// --- through runUpdate (fake fs, fake installer) ---

function fakeProject(status, extraFiles = {}) {
  const files = {
    "proj/.playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.40" }),
    "proj/.playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      commit: "old",
      source: "SRC",
    }),
    "SRC/.playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.49" }),
    ...extraFiles,
  };
  signFakeSource(files);
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [".playdreams"],
  };
  const gitRunner = (args) =>
    args[0] === "status" ? status : args[0] === "rev-parse" ? "new" : "";
  return { fsLike, gitRunner };
}

const installer =
  (copied, calls, extra = {}) =>
  async (url) => {
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
    return {
      install: (o) => {
        calls.push(o.dryRun);
        return {
          copied,
          unchanged: [],
          skipped: [],
          refreshed: [],
          current: [],
          customized: [],
          removed: [],
          ...extra,
        };
      },
      pruneObsoleteTemplates: () => ({ pruned: [] }),
    };
  };

async function run(
  status,
  { dryRun = false, force = false, copied = [], files = {}, extra = {}, reconcileEnvFn } = {},
) {
  const { fsLike, gitRunner } = fakeProject(status, files);
  const logs = [];
  const calls = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    dryRun,
    force,
    log: (m) => logs.push(m),
    importFn: installer(copied, calls, extra),
    ...(reconcileEnvFn ? { reconcileEnvFn } : {}),
  });
  return { res, logs, calls };
}

test("runUpdate: an untracked file the update would overwrite blocks and names it; nothing installed", async () => {
  const { res, logs, calls } = await run("?? AGENTS.md", {
    copied: ["AGENTS.md"],
    files: { "proj/AGENTS.md": "mine" },
  });
  assert.equal(res.ok, false);
  assert.ok(
    logs.some((l) => /^\[update\] BLOCKED by 1 path/.test(l)),
    logs.join("\n"),
  );
  assert.ok(logs.includes("    AGENTS.md — untracked — the update would overwrite or delete it"));
  assert.deepEqual(calls, [true], "only the dry-run plan ran");
});

test("runUpdate: unrelated untracked material does not block", async () => {
  const { res, calls } = await run("?? build/\n?? .playdreams/var/dani/\n?? export/game.apk", {
    copied: [".playdreams/scripts/x.mjs"],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [true, false], "dry-run plan, then the real install");
});

test("runUpdate --dry-run: evaluates the gate, prints the blocking list, exits ok (reports, never refuses)", async () => {
  const { res, logs } = await run(" M Game/main.gd", { dryRun: true });
  assert.equal(res.ok, true);
  assert.ok(
    logs.some((l) => /clean-tree gate: the real update would be BLOCKED by 1 path/.test(l)),
  );
  assert.ok(logs.includes("    Game/main.gd — tracked change (M)"));
  const clean = await run("", { dryRun: true });
  assert.ok(clean.logs.includes("[update] clean-tree gate: PASS"));
});

test("runUpdate --force: prints what it proceeds past", async () => {
  const { res, logs } = await run(" M Game/main.gd", { force: true });
  assert.equal(res.ok, true);
  assert.ok(logs.some((l) => /--force: proceeding past 1 path/.test(l)));
});

// --- the summary (lib/update-summary.mjs) through runUpdate ---

test("runUpdate summary: removals counted and named, notice crossed, new root entries, MCP move, env-key feature", async () => {
  const foreign = [
    ...Array.from({ length: 394 }, (_, i) => `.playdreams/engines/unity/f${i}.md`),
    ...Array.from({ length: 120 }, (_, i) => `.playdreams/engines/web/f${i}.md`),
  ];
  const { res, logs } = await run("", {
    copied: [".codex/config.toml", ".playdreams/scripts/x.mjs"],
    extra: {
      engineForeignRemoved: foreign,
      mcpUserMoved: [{ file: ".playdreams/mcp-base.json", servers: ["my-server"] }],
    },
    files: {
      "proj/.playdreams/harness-version.json": JSON.stringify({
        version: "1.185.0",
        commit: "old",
        source: "SRC",
      }),
      "SRC/.playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.188.1" }),
    },
    reconcileEnvFn: () => ({ appended: ["DASHSCOPE_API_KEY"], seen: ["DASHSCOPE_API_KEY"] }),
  });
  assert.equal(res.ok, true);
  const all = logs.join("\n");
  assert.match(all, /removed 514 \(engines: unity, web — not the selected engine \(godot\)\)/);
  assert.match(
    all,
    /notice \(v1\.188\.0\): Sprite Studio is now Art Studio; URL \/sprite-studio -> \/art-studio/,
  );
  assert.match(all, /new at the project root: \.codex\/ \(config\.toml\)$/m);
  assert.match(all, /moved 1 project MCP server\(s\) to \.playdreams\/mcp-user\.json .*my-server/);
  assert.match(all, /configure: DASHSCOPE_API_KEY \(Wan 2\.2 image-to-video via Alibaba Cloud/);
});
