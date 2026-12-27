// @policy-test skip: boots against|server lists|boots in probe
// The release pack runs the install file set and its content rules (one real install, ~6 s); the
// three server/hook boot tests are left to the full suite.
// A REAL art-profile install (install-into.mjs --profile art) into a temp dir: the exact file set
// (pinned, so drift is visible), no _bmad / Civi / Dani / gates / Godot tree, every settings hook
// boots against the art file set, the server lists exactly the art groups, and studio-launch
// resolves claude and builds its argv there. Pinned set:
//   UPDATE_GOLDEN=1 node --test .playdreams/scripts/install-profile-art.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installDifferences } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { ignoredStoreDeps, rpcPipes } from "./playdreams-mcp/studio-testkit.mjs";
import { hookFileOf } from "./settings-hooks-merge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
const SRC = join(HERE, "..", "..");
const PINNED = join(HERE, "__fixtures__", "install-profile", "art-files.json");
const ART_GROUPS = ["art", "assets", "chat", "civcharts", "pd", "studio"];
const SESSION = "11111111-aaaa-4bbb-8ccc-000000000001";
let T;
let FILES;

const walk = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [relative(T, join(d, e.name)).replaceAll("\\", "/")],
  );
const node = (args, opts = {}) =>
  spawnSync(process.execPath, args, {
    windowsHide: true,
    cwd: T,
    encoding: "utf8",
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: T },
    timeout: 60_000,
    ...opts,
  });

before(() => {
  T = makeTempDir("art-install-");
  execFileSync(
    process.execPath,
    [join(SRC, ".playdreams/scripts/install-into.mjs"), T, "--profile", "art"],
    { windowsHide: true, encoding: "utf8", stdio: "pipe", env: spawnEnvForTests() },
  );
  FILES = walk(T)
    .filter((f) => !f.startsWith(".playdreams/var/"))
    .sort();
});

test("the art install holds exactly the pinned file set", () => {
  if (process.env.UPDATE_GOLDEN === "1") {
    mkdirSync(dirname(PINNED), { recursive: true });
    writeFileSync(PINNED, `${JSON.stringify(FILES, null, 2)}\n`);
  }
  const pinned = JSON.parse(readFileSync(PINNED, "utf8"));
  assert.deepEqual(
    {
      added: FILES.filter((f) => !pinned.includes(f)),
      gone: pinned.filter((f) => !FILES.includes(f)),
    },
    { added: [], gone: [] },
    "the art file set drifted: review, then UPDATE_GOLDEN=1",
  );
});

test("every file of the art install has the shipped bytes, except what the profile writes", async () => {
  const made = [
    ...[".claude/commands/jen.md", ".claude/settings.json", ".mcp.json", "CLAUDE.md"],
    ".playdreams/config.json",
  ];
  assert.deepEqual((await installDifferences(T, { made })).wrong, []);
});

test("no _bmad, no Civi or Dani, no Godot tree, no engine files", () => {
  const bad = FILES.filter((f) =>
    /^_bmad\/|personas\/(civi|dani)\/|agents\/(civi|dani)\.md$|commands\/(civi|dani)\.md$|^\.playdreams\/(engines|mcp-servers|code-templates|engine-maps)\/|^autoloads\/|harness-doctrine\.md$/.test(
      f,
    ),
  );
  assert.deepEqual(bad, []);
  assert.deepEqual(
    FILES.filter((f) => f.startsWith(".claude/agents/")),
    [".claude/agents/jen.md"],
  );
});

test("no gate hooks: the hooks are the art ones plus the libraries shipped modules import", () => {
  const hooks = FILES.filter((f) => /^\.playdreams\/hooks\/[^/]+\.mjs$/.test(f)).map((f) =>
    f.slice(".playdreams/hooks/".length),
  );
  assert.deepEqual(hooks, [
    "art-actor-gate.mjs",
    "art-bypass-gate.mjs",
    "art-pretool-dispatch.mjs",
    "art-record-guard.mjs",
    "art-stop-dispatch.mjs",
    "block-secret-reads.mjs",
    "hook-io.mjs",
    "prompt-record.mjs",
    "studio-rewake-lock.mjs",
    "studio-rewake-wait.mjs",
    "studio-rewake.mjs",
    "studio-secret-gate.mjs",
    "studio-session.mjs",
    "transcript-anchors.mjs",
    "transcript-extract.mjs",
    "transcript-locate.mjs",
    "update-recover.mjs",
  ]);
});

const settingsEntries = () => {
  const s = JSON.parse(readFileSync(join(T, ".claude/settings.json"), "utf8"));
  return Object.entries(s.hooks).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((e) => ({ event, e }))),
  );
};

test("every settings hook names a file in the art install, with its stock execution mode", () => {
  const entries = settingsEntries();
  assert.ok(entries.length >= 3);
  for (const { e } of entries)
    assert.ok(FILES.includes(`.playdreams/hooks/${hookFileOf(e.command)}`), e.command);
  const rewake = entries.find(({ e }) => hookFileOf(e.command) === "studio-rewake.mjs");
  assert.equal(rewake?.e.asyncRewake, true);
});

test("every settings hook boots against the art file set and allows a benign payload", () => {
  const payloads = {
    PreToolUse: [
      { tool_name: "Read", tool_input: { file_path: join(T, "CLAUDE.md") } },
      { tool_name: "Bash", tool_input: { command: "git status" } },
      { tool_name: "mcp__playdreams__art_list", tool_input: {} },
    ],
    UserPromptSubmit: [{ prompt: "make a cat sprite" }],
    Stop: [{ stop_hook_active: false }],
  };
  for (const { event, e } of settingsEntries()) {
    for (const p of payloads[event] ?? [{}]) {
      const r = node([join(T, ".playdreams/hooks", hookFileOf(e.command))], {
        input: JSON.stringify({ ...p, session_id: SESSION, cwd: T, hook_event_name: event }),
      });
      const what = `${event} ${hookFileOf(e.command)} ${p.tool_name ?? ""}`;
      assert.equal(r.status, 0, `${what}: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /GATE ERROR|ERR_MODULE_NOT_FOUND|Cannot find module/, what);
      assert.doesNotMatch(r.stdout, /"deny"/, what);
    }
  }
});

test(".mcp.json is only the playdreams server; the composed files are in sync", () => {
  const mcp = JSON.parse(readFileSync(join(T, ".mcp.json"), "utf8"));
  assert.deepEqual(Object.keys(mcp.mcpServers), ["playdreams"]);
  assert.match(readFileSync(join(T, ".codex/config.toml"), "utf8"), /\[mcp_servers\.playdreams\]/);
  for (const s of ["mcp-build.mjs", "projection-build.mjs"]) {
    const r = node([join(T, ".playdreams/scripts", s), "--check"]);
    assert.equal(r.status, 0, `${s} --check: ${r.stdout}${r.stderr}`);
  }
});

test("the installed server lists exactly the art groups (studio on, hosted from cache, offline)", async () => {
  const imp = (rel) =>
    import(pathToFileURL(join(T, ".playdreams/scripts/playdreams-mcp", rel)).href);
  const { startServer } = await imp("server.mjs");
  const { inProcessWorkerFactory } = await imp("studio-app.mjs");
  const { writeToolsCache } = await imp("hosted-cache.mjs");
  const tool = (name) => ({ name, description: name, inputSchema: { type: "object" } });
  for (const g of ["assets", "gdk", "templates"])
    writeToolsCache(T, g, { fetchedAt: "2026-11-15T00:00:00Z", tools: [tool("get_server_info")] });
  const pipes = rpcPipes();
  const srv = await startServer({
    root: T,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }) },
    hosted: { fetchImpl: () => Promise.reject(new Error("offline")) },
  });
  try {
    await pipes.init();
    const { tools } = (await pipes.call("tools/list", {})).result;
    const groups = [...new Set(tools.map((t) => t.name.split("_")[0]))].sort();
    assert.deepEqual(groups, ART_GROUPS);
  } finally {
    pipes.input.end();
    await srv.done;
  }
});

test("the installed server boots in probe mode (no studio, no hosted) inside the art set", () => {
  const frames = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t" } },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ];
  const r = node([join(T, ".playdreams/scripts/playdreams-mcp/server.mjs")], {
    input: `${frames.map((f) => JSON.stringify(f)).join("\n")}\n`,
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: T, PD_MCP_PROBE: "1" },
  });
  const msgs = r.stdout.split(/\r?\n/).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const tools = msgs.find((m) => m.id === 2)?.result?.tools ?? [];
  assert.equal(msgs.find((m) => m.id === 1)?.result?.serverInfo?.name, "playdreams", r.stderr);
  assert.ok(
    tools.some((t) => t.name === "pd_status"),
    r.stderr,
  );
  assert.ok(tools.every((t) => ART_GROUPS.includes(t.name.split("_")[0])));
});

test("studio-launch resolves claude and builds the channel argv in the art install", async () => {
  const bin = join(T, "fake-bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, process.platform === "win32" ? "claude.exe" : "claude");
  writeFileSync(exe, "", { mode: 0o755 });
  const mod = await import(pathToFileURL(join(T, ".playdreams/scripts/studio-launch.mjs")).href);
  const env = { PATH: bin, Path: bin, PATHEXT: ".COM;.EXE" };
  // Use sibling fixtures even when os.tmpdir() is inside the source checkout.
  assert.equal(mod.resolveClaude({ env, cwd: T }), null, "never pick a binary inside the cwd");
  const cwd = makeTempDir("art-launch-cwd-");
  assert.deepEqual(mod.resolveClaude({ env, cwd }), { kind: "exe", file: exe });
  assert.deepEqual(mod.launchArgv(["--resume"]), [
    "--dangerously-load-development-channels",
    "server:playdreams",
    "--resume",
  ]);
});

test("the thin CLAUDE.md never imports the doctrine and names the launcher", () => {
  const md = readFileSync(join(T, "CLAUDE.md"), "utf8");
  assert.doesNotMatch(md, /^@\.playdreams\/harness-doctrine\.md/m);
  assert.match(md, /studio-launch\.mjs/);
  assert.match(md, /Approve/);
  const cfg = JSON.parse(readFileSync(join(T, ".playdreams/config.json"), "utf8"));
  assert.equal(cfg.installProfile, "art");
  assert.equal(cfg.engine, undefined);
  assert.ok(existsSync(join(T, ".playdreams/harness-version.json")));
});

test("an inspiration record citing a pattern spec is checked, not crashed, in the art install", async () => {
  const { draw } = await import(
    pathToFileURL(join(SRC, ".playdreams/scripts/jen-wildcard.mjs")).href
  );
  const facets = ["domain", "strategy"];
  const dir = (title, position) => ({
    title,
    position,
    intent: "i",
    winsFor: "w",
    failsWhen: "f",
    givesUp: "g",
  });
  const specRel = ".playdreams/var/jen/ui-patterns/shop.json";
  mkdirSync(join(T, ".playdreams/var/jen/ui-patterns"), { recursive: true });
  mkdirSync(join(T, "refs"), { recursive: true });
  writeFileSync(join(T, "refs", "shop.png"), "png");
  writeFileSync(
    join(T, specRel),
    JSON.stringify({
      schema_version: 1,
      screen: "shop",
      presentation: "modal",
      layout: "title, offer grid, close",
      hierarchy: ["best offer", "close"],
      states: [
        { id: "loading", need: "n/a", why: "local catalogue" },
        { id: "empty", need: "n/a", why: "never empty" },
        { id: "error", need: "n/a", why: "no network" },
      ],
      entry: [{ from: "map", trigger: "coins" }],
      exit: [{ to: "back", trigger: "close" }],
      monetization_hook: { type: "none" },
      pattern_not_pixels: { borrowed: ["best offer first"], must_differ: ["all art"] },
      sources: [{ id: "user:shop sketch", path: "refs/shop.png" }],
    }),
  );
  const rec = join(T, ".playdreams/var/jen/inspiration/shop.json");
  mkdirSync(dirname(rec), { recursive: true });
  writeFileSync(
    rec,
    JSON.stringify({
      schemaVersion: 1,
      topic: "shop",
      surface: "art-direction",
      prime: {
        locked: ["16:9"],
        open: "depiction",
        hit: "h",
        reflex: "candy",
        secondReflex: "muted candy",
      },
      widen: { wildcard: { seed: 42, facets, cards: draw(3, facets, 42) } },
      choose: {
        axis: "depiction",
        directions: [dir("Survey chart", "cartographic"), dir("Diorama", "physical")],
        discards: [{ idea: "pixel", why: "reflex" }],
        escapeHatch: "none of these",
      },
      patternSpecs: [specRel],
    }),
  );
  const r = node([join(T, ".playdreams/scripts/jen-inspiration-check.mjs"), rec, "--root", T]);
  assert.doesNotMatch(`${r.stdout}${r.stderr}`, /ENOENT|at .*\.mjs:\d+/);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});
