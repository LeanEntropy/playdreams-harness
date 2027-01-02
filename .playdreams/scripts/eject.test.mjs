import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs, {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { eject, inventoryUserFiles, planEject } from "./eject.mjs";
import { installFresh } from "./engine-track-fixture.mjs";
import {
  HARNESS_GITIGNORE_BLOCK,
  HARNESS_GITIGNORE_MARKER,
  hashContent,
  SIGNING_CREDENTIAL_RULES,
} from "./install-into.mjs";
import { BLOCK_END, HOOK_COMMAND, NEW_AGENTS, withBlock } from "./lib/codex-target.mjs";
import { upsertUnityServer } from "./lib/codex-unity-server.mjs";
import { backup } from "./lib/eject-backup.mjs";
import { markerFor } from "./lib/engine-manual.mjs";
import { recordEntryScriptRun } from "./lib/pipeline-event.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const EJECT = ".playdreams/scripts/eject.mjs";
const THEIRS = [".claude/settings.json", ".claude/skills/x/SKILL.md", ".mcp.json", "CLAUDE.md"];

function write(root, rel, body = "x") {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
}

// A project with the harness installed + a game; .env.example is stock, .env.publisher.example edited.
function makeProject(root = makeTempDir("ph-eject-")) {
  const EXAMPLE = "# keys (stock)\n";
  write(root, ".env.example", EXAMPLE);
  write(root, ".env.publisher.example", "# my own notes\n");
  write(root, ".playdreams/scripts/x.mjs", "//");
  write(
    root,
    ".playdreams/seed-hashes.json",
    JSON.stringify({ ".env.example": [hashContent(EXAMPLE)] }),
  );
  write(root, "_bmad/gds/x.md", "#");
  // game files that MUST survive
  write(root, "project.godot", "[application]");
  write(root, "scenes/main.tscn", "[gd_scene]");
  write(root, "docs/GDD.md", "# GDD");
  write(root, "MEMORY.md", "# game facts");
  write(root, ".env", "SECRET=1");
  // Another program's, or the user's own: never ours.
  for (const rel of THEIRS) write(root, rel, `their ${rel}`);
  writeFileSync(join(root, ".gitignore"), `Library/\n${HARNESS_GITIGNORE_BLOCK}`);
  return root;
}

test("planEject removes harness paths + stock seeds, preserves customized seeds", () => {
  const EXAMPLES = [".env.example", ".env.publisher.example"];
  const files = [...EXAMPLES, ...THEIRS, "AGENTS.md", ".playdreams", "_bmad", ".gitignore"];
  const present = (rel) => files.includes(rel);
  const isStock = (rel) => rel === ".env.example";
  const plan = planEject({ present, isStock });
  assert.deepEqual(plan.remove, ["_bmad", ".env.example", ".playdreams"]);
  assert.deepEqual(plan.preserveCustomized, [".env.publisher.example"]);
  assert.equal(plan.stripGitignore, true);
});

test("eject --apply removes the harness, keeps the game, strips the gitignore block", () => {
  const root = makeProject();
  try {
    const res = eject({ root, apply: true, noGitCheck: true });
    assert.ok(res.applied);
    // harness gone
    for (const rel of [".playdreams", "_bmad", ".env.example"]) {
      assert.ok(!existsSync(join(root, rel)), `${rel} should be removed`);
    }
    assert.deepEqual(res.preserveCustomized, [".env.publisher.example"]);
    for (const rel of THEIRS)
      assert.equal(readFileSync(join(root, rel), "utf8"), `their ${rel}`, rel);
    // game intact
    for (const rel of ["project.godot", "scenes/main.tscn", "docs/GDD.md", "MEMORY.md", ".env"]) {
      assert.ok(existsSync(join(root, rel)), `${rel} must survive`);
    }
    // gitignore: harness block gone, user line kept
    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    assert.ok(!gi.includes(HARNESS_GITIGNORE_MARKER), "harness block stripped");
    assert.match(gi, /Library\//, "user lines preserved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// What an install leaves in the files Codex reads, beside what the user added to them.
const OUR_SERVER = '[mcp_servers.playdreams]\ncommand = "node"\n';
const UNITY = upsertUnityServer("", { url: "https://a.example", keyName: "K" }).text;
const MY_SERVER = '[mcp_servers.mine]\ncommand = "x"\n';
const ourHook = { type: "command", command: HOOK_COMMAND };
const myHook = { type: "command", command: "node my-check.mjs" };
const ourSkill = (id) => `---\nname: ${id}\n---\n${markerFor(`.playdreams/commands/${id}.md`)}\n`;
function codexFiles(root) {
  write(root, "AGENTS.md", withBlock("# My game\nBe kind.\n"));
  write(root, ".codex/config.toml", `${OUR_SERVER}\n${MY_SERVER}\n${UNITY}`);
  const hooks = { PreToolUse: [{ hooks: [ourHook, myHook] }], Stop: [{ hooks: [ourHook] }] };
  write(root, ".codex/hooks.json", JSON.stringify({ hooks }));
  write(root, ".agents/skills/civi/SKILL.md", ourSkill("civi"));
  write(root, ".agents/skills/civi/notes.md", "mine");
  write(root, ".agents/skills/jen/SKILL.md", ourSkill("jen"));
  write(root, ".agents/skills/my-skill/SKILL.md", "mine");
}

test("eject takes our part out of the files Codex reads, and the user's part stays", () => {
  const root = makeProject();
  codexFiles(root);
  const text = (rel) => readFileSync(join(root, rel), "utf8");
  const before = text(".codex/config.toml");
  const res = eject({ root, apply: true, noGitCheck: true });
  assert.equal(text(".codex/config.toml").trim(), MY_SERVER.trim());
  assert.equal(readFileSync(join(res.backupRoot, ".codex/config.toml"), "utf8"), before);
  assert.equal(text("AGENTS.md").trim(), "# My game\nBe kind.");
  assert.deepEqual(JSON.parse(text(".codex/hooks.json")), {
    hooks: { PreToolUse: [{ hooks: [myHook] }] },
  });
  assert.deepEqual(readdirSync(join(root, ".agents/skills")).sort(), ["civi", "my-skill"]);
  assert.deepEqual(readdirSync(join(root, ".agents/skills/civi")), ["notes.md"]);
  assert.deepEqual(res.notes, [
    "Yours, stays: .agents/skills/civi/notes.md, .agents/skills/my-skill",
  ]);
});

test("eject deletes the Codex files that hold nothing of the user's", () => {
  const root = makeProject();
  write(root, "AGENTS.md", withBlock(NEW_AGENTS));
  write(root, ".codex/config.toml", `${OUR_SERVER}\n${UNITY}`);
  write(root, ".codex/hooks.json", JSON.stringify({ hooks: { Stop: [{ hooks: [ourHook] }] } }));
  write(root, ".agents/skills/jen/SKILL.md", ourSkill("jen"));
  eject({ root, apply: true, noGitCheck: true });
  for (const rel of ["AGENTS.md", ".codex", ".agents"])
    assert.ok(!existsSync(join(root, rel)), rel);
});

test("eject leaves a damaged block, an unreadable file and a link alone, and says so", () => {
  const root = makeProject();
  const agents = withBlock("# My game\n").replace(BLOCK_END, "");
  write(root, "AGENTS.md", agents);
  write(root, ".codex/hooks.json", "{ broken");
  const elsewhere = makeTempDir("skills-elsewhere-");
  write(elsewhere, "civi/SKILL.md", ourSkill("civi"));
  mkdirSync(join(root, ".agents"));
  symlinkSync(elsewhere, join(root, ".agents/skills"), "junction");
  const res = eject({ root, apply: true, noGitCheck: true });
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), agents);
  assert.equal(readFileSync(join(root, ".codex/hooks.json"), "utf8"), "{ broken");
  assert.ok(existsSync(join(elsewhere, "civi/SKILL.md")));
  const [block, hooks, link] = res.notes;
  assert.match(block, /AGENTS\.md was not touched/);
  assert.match(hooks, /hooks\.json was not touched/);
  assert.match(link, /\.agents\/skills is a link/);
});

test("eject leaves a nested Unity project untouched", () => {
  const root = makeProject();
  try {
    write(root, "unity-game/Assets/Game.cs", "class Game{}");
    write(root, "unity-game/Library/x.bin", "bin");
    eject({ root, apply: true, noGitCheck: true });
    assert.ok(existsSync(join(root, "unity-game/Assets/Game.cs")));
    assert.ok(existsSync(join(root, "unity-game/Library/x.bin")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("eject dry-run makes no changes", () => {
  const root = makeProject();
  try {
    const res = eject({ root, apply: false });
    assert.equal(res.applied, false);
    assert.ok(existsSync(join(root, ".playdreams")), "dry-run must not delete");
    assert.ok(res.remove.includes(".playdreams"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const state = ".playdreams/var/state";
const userFiles = [
  `${state}/scope-state.json`,
  `${state}/economy-model.json`,
  `${state}/release-mint.key`,
  ".playdreams/skills/my-skill/SKILL.md",
  ".playdreams/var/art/registry/events.jsonl",
];
function fixture() {
  const root = makeProject();
  for (const [i, rel] of userFiles.entries()) write(root, rel, Buffer.from([i, 0xff, 0, 13, 10]));
  return { root, apply: true, backupRoot: makeTempDir("ph-backup-"), gitStatus: () => "" };
}

function snapshot(root) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        const bytes = readFileSync(path);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        return [path.slice(root.length + 1).replaceAll("\\", "/"), { sha256, size: bytes.length }];
      }),
  );
}

test("back up every unknown file byte-for-byte before removal and retain secret ignores", () => {
  const options = fixture();
  const { root, backupRoot } = options;
  const before = snapshot(root);
  eject(options);
  const copies = snapshot(backupRoot);
  for (const path of [...userFiles, "_bmad/gds/x.md"]) {
    assert.deepEqual(copies[path], before[path], `missing or corrupt backup of ${path}`);
    assert.ok(!existsSync(join(root, path)));
  }
  assert.equal(copies[".env"], undefined);
  assert.deepEqual(snapshot(root)[".env"], before[".env"]);
  const manifest = JSON.parse(readFileSync(join(backupRoot, "backup-manifest.json"), "utf8"));
  delete copies["backup-manifest.json"];
  delete copies[".gitignore"];
  assert.deepEqual(
    manifest,
    Object.keys(copies)
      .sort()
      .map((path) => ({ path, ...before[path] })),
  );
  const lines = readFileSync(join(root, ".gitignore"), "utf8").split(/\r?\n/);
  for (const rule of [".env", ".env.*", ...SIGNING_CREDENTIAL_RULES])
    assert.ok(lines.includes(rule), rule);
});

function gitAt(root) {
  return (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests(),
    });
}

test("git status after eject exposes no env, key or state", () => {
  const options = fixture();
  const { root } = options;
  const git = gitAt(root);
  git("init", "-q");
  write(root, ".env.local", "fake");
  write(root, "signing.key", "fake");
  eject(options);
  assert.doesNotMatch(
    git("status", "--porcelain", "-uall"),
    /var\/state|\.env\.local|\.env$|\.key/m,
  );
  git("check-ignore", "-q", `${state}/release-mint.key`);
});

test("nested parent repo refuses a sibling backup even with --no-git-check", () => {
  const mono = makeTempDir("mono-");
  const root = makeProject(join(mono, "games", "proj"));
  gitAt(mono)("init", "-q");
  write(root, `${state}/release-mint.key`, "fake");
  write(root, `${state}/scope-state.json`, "{}");
  const cli = fileURLToPath(new URL("./eject.mjs", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "--apply", "--no-git-check", ...args], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests({ ...process.env, GIT_CEILING_DIRECTORIES: mono }),
    });
  const before = snapshot(mono);
  for (const args of [[], ["--backup", join(mono, "new", "backup")]]) {
    const refused = run(...args);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /git work.*tree/i);
    assert.match(refused.stderr, /--backup <dir>/);
    assert.deepEqual(snapshot(mono), before);
    assert.deepEqual(readdirSync(join(mono, "games")), ["proj"]);
  }
  const dir = makeTempDir("external-");
  const applied = run("--backup", dir);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(readFileSync(join(dir, ".gitignore"), "utf8").trim(), "*");
  assert.ok(existsSync(join(dir, state, "release-mint.key")));
});

for (const engine of ["Unity", "Godot"]) {
  test(`${engine} install keeps credentials and build outputs ignored after eject`, () => {
    const root = installFresh(engine.toLowerCase(), smallSource(EJECT));
    const git = gitAt(root);
    git("init", "-q");
    // Keep the install itself out of status. Only stage the original ignore file
    // so AM means eject changed it and any newly exposed file shows up as ??.
    const installed = readdirSync(root).filter((f) => ![".git", ".gitignore"].includes(f));
    write(root, ".git/info/exclude", installed.map((f) => `/${f}`).join("\n"));
    git("-c", "core.autocrlf=false", "add", "--", ".gitignore");
    const status = () => git("status", "--porcelain", "-uall").trimEnd();
    const baseline = status(); // Stock environment examples may be explicitly unignored.
    const files = ["app.ipa", "app.xcarchive/profile", "app.apk", ".export/x", "signing.key"];
    if (engine === "Unity")
      files.push("mcpServer.json", "UserSettings/mcpServer.json", "Library/x", "Temp/x");
    else files.push(".godot/x", "export_credentials.cfg");
    for (const file of files) write(root, file, "fake");
    assert.equal(status(), baseline);
    eject({ root, apply: true, noGitCheck: true });
    assert.equal(status(), "AM .gitignore");
    for (const file of files) assert.ok(existsSync(join(root, file)), file);
  });
}

test("interrupted removal reports recovery paths and the installed CLI can retry", () => {
  const root = installFresh("godot", smallSource(EJECT));
  const first = makeTempDir("first-");
  write(root, `${state}/release-mint.key`, "original");
  const stopped = join(root, ".playdreams");
  assert.throws(
    () =>
      eject({
        root,
        backupRoot: first,
        apply: true,
        noGitCheck: true,
        remove(file, opts) {
          if (file === stopped) throw new Error("EPERM");
          rmSync(file, opts);
        },
      }),
    (err) => {
      assert.match(err.message, /EPERM/);
      assert.match(err.message, /verified backup/i);
      assert.ok(err.message.includes(first));
      assert.ok(err.message.includes(stopped));
      assert.match(err.message, /remaining.*\.playdreams/i);
      assert.match(err.message, /new.*--backup/i);
      return true;
    },
  );
  assert.ok(!existsSync(join(root, "_bmad")));
  const cli = join(root, ".playdreams/scripts/eject.mjs");
  assert.ok(existsSync(cli));
  write(root, `${state}/release-mint.key`, "new");
  const second = makeTempDir("second-");
  const retry = spawnSync(
    process.execPath,
    [cli, "--apply", "--no-git-check", "--backup", second],
    {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests(),
    },
  );
  assert.equal(retry.status, 0, retry.stderr);
  assert.ok(!existsSync(join(root, ".playdreams")));
  assert.equal(readFileSync(join(first, state, "release-mint.key"), "utf8"), "original");
  assert.equal(readFileSync(join(second, state, "release-mint.key"), "utf8"), "new");
});

test("an existing backup directory is private and ignored before copying", () => {
  const options = fixture();
  const dir = options.backupRoot;
  if (process.platform !== "win32") chmodSync(dir, 0o755);
  eject({
    ...options,
    copyFile(from, to) {
      if (process.platform !== "win32") assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8").trim(), "*");
      copyFileSync(from, to);
    },
  });
});

test("a failed ignore rewrite preserves the rules and reports manual cleanup", (t) => {
  const options = fixture();
  const file = join(options.root, ".gitignore");
  const original = readFileSync(file, "utf8");
  t.mock.method(fs, "renameSync", () => {
    throw new Error("EPERM");
  });
  assert.throws(
    () => eject(options),
    (err) => {
      assert.ok(err.message.includes(options.backupRoot));
      assert.ok(err.message.includes(file));
      assert.match(err.message, /manually/i);
      assert.doesNotMatch(err.message, /retry/i);
      return true;
    },
  );
  assert.ok(!existsSync(join(options.root, ".playdreams")));
  assert.equal(readFileSync(file, "utf8"), original);
});

test("Windows backup requests an owner-only ACL and warns if icacls fails", () => {
  const dir = makeTempDir("backup with spaces-");
  const calls = [];
  const warnings = [];
  backup({
    dir,
    inventory: [],
    sourcesUnchanged: () => true,
    platform: "win32",
    username: "owner",
    run(cmd, args) {
      calls.push([cmd, args]);
      throw new Error("ACL unavailable");
    },
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(calls, [["icacls", [dir, "/inheritance:r", "/grant:r", "owner:(OI)(CI)F"]]]);
  assert.match(warnings.join("\n"), /ACL unavailable/);
  assert.ok(existsSync(join(dir, "backup-manifest.json")));
});

for (const [label, inject, message] of [
  [
    "second copy fails",
    () => {
      let count = 0;
      return {
        copyFile(from, to) {
          if (++count === 2) throw new Error("disk full");
          copyFileSync(from, to);
        },
      };
    },
    /disk full/,
  ],
  [
    "git fails",
    () => ({
      gitStatus() {
        throw new Error("broken git");
      },
    }),
    /--no-git-check/,
  ],
  ["git is dirty", () => ({ gitStatus: () => " M game.txt" }), /--no-git-check/],
  ["copy is truncated", () => ({ copyFile: (_, to) => writeFileSync(to, "") }), /hash|sha256/i],
]) {
  test(`${label} leaves every source intact`, () => {
    const options = fixture();
    const before = snapshot(options.root);
    assert.throws(() => eject({ ...options, ...inject() }), message);
    assert.deepEqual(snapshot(options.root), before);
    assert.ok(!existsSync(join(options.backupRoot, "backup-manifest.json")));
    if (label.startsWith("git")) assert.deepEqual(readdirSync(options.backupRoot), []);
  });
}

test("only a listed stock match is skipped, including managed directories", () => {
  const { root } = fixture();
  const stock = ".playdreams/scripts/x.mjs";
  const edited = ".playdreams/scripts/edited.mjs";
  const unlisted = ".playdreams/unlisted.json";
  const managed = "_bmad/gds/x.md";
  write(root, edited, "my edit");
  write(root, unlisted, "{}");
  const listed = [stock, edited, managed];
  write(
    root,
    ".playdreams/template-manifest.json",
    JSON.stringify({
      managed: { files: [stock, edited], directories: ["_bmad/"] },
    }),
  );
  write(
    root,
    ".playdreams/stock-hashes.json",
    JSON.stringify({
      [stock]: [hashContent("//")],
      [edited]: [hashContent("old")],
      [unlisted]: [hashContent("{}")],
      [managed]: [hashContent("#")],
    }),
  );
  const inventory = inventoryUserFiles(root, {
    manifestPaths: new Set(listed),
    isStock: (p) => p !== edited,
  });
  assert.ok(inventory.includes(edited));
  assert.ok(inventory.includes(unlisted));
  assert.ok(!inventory.includes(stock));
  const plan = eject({ root, now: () => new Date("2026-12-16T12:34:56Z") });
  assert.deepEqual(plan.inventory, inventory);
  assert.ok(!plan.inventory.includes(managed));
  assert.match(
    plan.backupRoot.slice(root.length),
    /^\.playdreams-eject-2026-?12-?16T12-?34-?56.*Z$/,
  );
  assert.ok(plan.backupRoot.startsWith(root));
  assert.ok(!existsSync(plan.backupRoot));
});

test("backup cannot resolve into the project or overwrite earlier data", () => {
  const options = fixture();
  const { root, backupRoot } = options;
  const before = snapshot(root);
  const alias = join(backupRoot, "alias");
  symlinkSync(root, alias, "junction");
  for (const dir of [root, join(root, "new"), join(alias, ".playdreams", "new"), backupRoot]) {
    assert.throws(() => eject({ ...options, backupRoot: dir }), /--backup/);
    assert.deepEqual(snapshot(root), before);
  }
});

test("do not follow links to external data while walking deletion roots", () => {
  const options = fixture();
  const external = makeTempDir("external-");
  write(external, "outside", "untouched");
  symlinkSync(external, join(options.root, ".playdreams", "local"), "junction");
  assert.throws(() => eject(options), /link/i);
  assert.deepEqual(readdirSync(options.backupRoot), []);
  assert.equal(readFileSync(join(external, "outside"), "utf8"), "untouched");
});

test("CLI preview, git failure and explicit non-repo override with a custom backup", () => {
  const { root, backupRoot } = fixture();
  const folded = ["_bmad/gds/x.md", "_bmad/gds/stub.md", ".playdreams/scripts/x.mjs"];
  write(root, folded[1]);
  write(
    root,
    ".playdreams/stock-hashes.json",
    JSON.stringify({ [folded[2]]: [hashContent("//")] }),
  );
  const cli = fileURLToPath(new URL("./eject.mjs", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args, "--backup", backupRoot, root], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: spawnEnvForTests({ ...process.env, GIT_CEILING_DIRECTORIES: join(root, "..") }),
    });
  const before = snapshot(root);
  const preview = run("--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes(backupRoot));
  function checkSummary(text) {
    assert.match(text, /likely yours/i);
    for (const rel of userFiles) assert.ok(text.includes(rel));
    for (const rel of folded) assert.ok(!text.includes(rel));
    assert.match(text, /3 other files/i);
    assert.ok(text.indexOf(userFiles[0]) < text.indexOf("3 other files"));
  }
  checkSummary(preview.stdout);
  const refused = run("--apply");
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /--no-git-check/);
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(readdirSync(backupRoot), []);
  const applied = run("--apply", "--no-git-check");
  assert.equal(applied.status, 0, applied.stderr);
  checkSummary(applied.stdout);
  const copies = snapshot(backupRoot);
  for (const rel of [...userFiles, ...folded]) assert.deepEqual(copies[rel], before[rel]);
  assert.ok(!existsSync(join(root, ".playdreams")));
});

test("a new file written during the backup stops deletion", () => {
  const options = fixture();
  const late = `${state}/new.json`;
  assert.throws(
    () =>
      eject({
        ...options,
        copyFile(from, to) {
          copyFileSync(from, to);
          write(options.root, late, "new");
        },
      }),
    /changed/i,
  );
  assert.equal(readFileSync(join(options.root, late), "utf8"), "new");
  assert.ok(!existsSync(join(options.backupRoot, "backup-manifest.json")));
});

test("the CLI exit listener cannot recreate the ejected harness", () => {
  const options = fixture();
  const { root } = options;
  const proc = new EventEmitter();
  const argv1 = join(root, ".playdreams/scripts/eject.mjs");
  recordEntryScriptRun({ proc, argv1, root, env: { HARNESS_TELEMETRY: "on" } });
  eject(options);
  proc.emit("exit", 0);
  assert.ok(!existsSync(join(root, ".playdreams")));
});

test("keep project ignore rules appended directly to the harness block", () => {
  const options = fixture();
  write(options.root, ".gitignore", `${HARNESS_GITIGNORE_BLOCK}private-data/\n`);
  eject(options);
  const lines = readFileSync(join(options.root, ".gitignore"), "utf8").split(/\r?\n/);
  assert.ok(lines.includes("private-data/"));
  assert.ok(!lines.includes("node_modules/"));
});
