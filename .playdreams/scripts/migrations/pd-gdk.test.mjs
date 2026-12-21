// The PD MCP rename migration end to end: a temp project with the old entries, the old server
// directory and an injected harness-new mcp-base.json (the pd- names); each case writes the sidecar
// (update-harness step 6), runs the migration with an INJECTED probe (never the live service), then
// mcp-resolve --apply.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GDK_NEW, OLD_DIR_REL } from "../lib/mcp-renamed.mjs";
import { reconnectLine } from "../lib/pd-key-login.mjs";
import { fixLine } from "../lib/pd-key-reasons.mjs";
import { PD_GDK_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { buildMcpConfig } from "../mcp-build.mjs";
import { runResolve } from "../mcp-resolve.mjs";
import {
  addPdGdkEntries,
  pdGdkState,
  probeAndComplete,
  readMigrations,
  runMigration,
} from "./pd-gdk.mjs";
import { composedBase } from "./pd-gdk-probe.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "pd-gdk.mjs");
const MCP_VAR = ["$", "{PLAYDREAMS_MCP_TOKEN}"].join("");
const TPL_VAR = ["$", "{PLAYDREAMS_TEMPLATES_TOKEN}"].join("");
const NEW_HELPER = "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN";
const OLD_HELPER = "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_TEMPLATES_TOKEN";
const GLOBS = ["mcp__pd-game-design-knowledge__*", "mcp__pd_game_design_knowledge__*"];
const OLD_GDK = {
  type: "stdio",
  command: "node",
  args: [".playdreams/mcp-servers/node_modules/tsx/dist/cli.mjs", `${OLD_DIR_REL}/server.ts`],
};
const http = (url, tokenVar, helper) => ({
  type: "http",
  url,
  headers: { Authorization: `Bearer ${tokenVar}` },
  headersHelper: helper,
});
const PD_GDK = http("https://pd-gdk.example/mcp", MCP_VAR, NEW_HELPER);
const ASSET_BANK = http("https://asset-bank.example", MCP_VAR, NEW_HELPER);
const OLD_TEMPLATES = http("https://templates.example", TPL_VAR, OLD_HELPER);
const NEW_BASE = {
  mcpServers: {
    [GDK_NEW]: http("https://pd-gdk.example/mcp/v2", MCP_VAR, NEW_HELPER),
    "pd-asset-bank": ASSET_BANK,
    "pd-code-templates": http("https://templates.example", MCP_VAR, NEW_HELPER),
    context7: { type: "stdio", command: "node", args: ["context7.mjs"] },
  },
};
const pass = async () => ({ status: "pass", ok: true });
const fail = async () => ({ status: "fail", ok: false, reason: "probe:tools: missing x" });
const refresh = async () => ({ ok: true });

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
};

function project({ web = false, templates = OLD_TEMPLATES, settings, oldDir = true } = {}) {
  const root = join(makeTempDir("pdgdk-mig-"), "proj");
  mkdirSync(root, { recursive: true });
  if (oldDir) {
    mkdirSync(join(root, OLD_DIR_REL), { recursive: true });
    writeFileSync(join(root, OLD_DIR_REL, "server.ts"), "// the old server\n");
  }
  const engine = web ? "web" : "godot";
  put(root, ".playdreams/config.json", { engine });
  put(root, `.playdreams/engines/${engine}/mcp.json`, {
    ...(web ? { base: [GDK_NEW, "context7"] } : {}),
    mcpServers: {},
  });
  put(root, ".playdreams/mcp-base.json", NEW_BASE);
  put(root, ".playdreams/scripts/playdreams-mcp/hosted-upstreams.json", {
    upstreams: [{ group: "gdk", server: GDK_NEW, url: `${PD_GDK_ORIGIN}/mcp` }],
  });
  const old = oldDir ? { "game-design-knowledge": OLD_GDK } : {};
  put(root, ".mcp.json", {
    mcpServers: { ...old, "pd-gdk": PD_GDK, "asset-bank": ASSET_BANK, templates },
  });
  put(root, ".claude/settings.json", settings ?? { permissions: { allow: ["Bash(node:*)"] } });
  return root;
}

const writeSidecar = (root) =>
  writeFileSync(
    join(root, ".mcp.json.harness-new"),
    `${JSON.stringify(buildMcpConfig({ root }), null, 2)}\n`,
  );

function resolveApply(root) {
  const chunks = [];
  runResolve({ root, argv: ["--apply"], out: { write: (s) => chunks.push(s) } });
  return chunks.join("");
}

async function sequence(root, probe) {
  writeSidecar(root);
  const r = await runMigration({ root, probe, refresh });
  const report = resolveApply(root);
  return { ...r, report, servers: readJson(join(root, ".mcp.json")).mcpServers };
}

function assertDone(root, r) {
  assert.ok(GDK_NEW in r.servers, `${GDK_NEW} is configured`);
  assert.ok(!("game-design-knowledge" in r.servers), "the stdio entry is gone");
  assert.ok(!("pd-gdk" in r.servers), "the pd-gdk entry is gone");
  assert.ok(!existsSync(join(root, OLD_DIR_REL)), "the old directory is gone");
  assert.equal(r.state, "done");
  assert.equal(readMigrations(root).gdkRename, "done");
  assert.equal(readMigrations(root).gdkRenameProbe.status, "pass");
  const reconnect = r.lines.find((l) => l.startsWith("Reconnect MCP servers:"));
  // The same servers as the final .mcp.json names (mcp-resolve may reorder its keys).
  const names = (l) =>
    l
      .replace(/^.*reconnect (.*) \(or.*$/, "$1")
      .split(", ")
      .sort();
  assert.deepEqual(names(reconnect), names(reconnectLine(root)), r.lines.join("\n"));
  for (const name of Object.keys(r.servers).filter((n) => n.startsWith("pd-"))) {
    assert.ok(reconnect.includes(name), `${name} is named: ${reconnect}`);
  }
  assert.ok(!reconnect.includes("context7"), reconnect);
}

test("a passing probe ends with only the pd- names and the old directory gone", async () => {
  const root = project();
  const r = await sequence(root, pass);
  assertDone(root, r);
  assert.deepEqual(Object.keys(r.servers).sort(), [
    "context7",
    "pd-asset-bank",
    "pd-code-templates",
    GDK_NEW,
  ]);
  const allow = readJson(join(root, ".claude/settings.json")).permissions.allow;
  for (const g of GLOBS) assert.ok(allow.includes(g), `${g} allowed`);
  assert.ok(allow.includes("Bash(node:*)"), "existing permissions kept");
});

test("a failing probe leaves both old design-knowledge entries working", async () => {
  const root = project();
  const r = await sequence(root, fail);
  assert.ok(GDK_NEW in r.servers);
  assert.deepEqual(r.servers["game-design-knowledge"], OLD_GDK);
  assert.deepEqual(r.servers["pd-gdk"], PD_GDK);
  assert.ok(existsSync(join(root, OLD_DIR_REL, "server.ts")));
  assert.equal(r.state, "pending");
  assert.equal(readMigrations(root).gdkRename, "pending");
  assert.equal(readMigrations(root).gdkRenameProbe.status, "fail");
  assert.ok(
    r.lines.some((l) => l.startsWith("[mcp-rename] design-knowledge migration pending — ")),
    r.lines.join("\n"),
  );
  assert.ok(r.lines.includes(`Fix: ${fixLine(readMigrations(root).gdkRenameProbe.reason)}`));
  assert.match(
    r.report,
    /game-design-knowledge: kept \(pending pd-game-design-knowledge migration\)/,
  );
  assert.match(r.report, /pd-gdk: kept \(pending pd-game-design-knowledge migration\)/);
  assert.ok(!("asset-bank" in r.servers) && !("templates" in r.servers), "immediate renames done");
});

test("a later pass completes it", async () => {
  const root = project();
  assert.equal((await sequence(root, fail)).state, "pending");
  const later = await probeAndComplete(root, { probe: pass, refresh });
  writeSidecar(root);
  resolveApply(root);
  assertDone(root, { ...later, servers: readJson(join(root, ".mcp.json")).mcpServers });
  const again = await probeAndComplete(root, { probe: fail, refresh });
  assert.deepEqual(again, { state: "done", lines: [] }, "done never probes again");
});

test("a web project migrates the same way", async () => {
  const root = project({ web: true });
  const r = await sequence(root, pass);
  assertDone(root, r);
});

test("a 1.185 project (legacy pdGdk done, a pd-gdk entry, no old dir) still probes", async () => {
  const root = project({ oldDir: false });
  put(root, ".playdreams/var/state/migrations.json", { pdGdk: "done" });
  assert.equal(pdGdkState(root), "pending", "a pd-gdk entry means the rename is pending");
  let probed = 0;
  const r = await sequence(root, async () => {
    probed++;
    return { status: "pass" };
  });
  assert.equal(probed, 1);
  assertDone(root, r);
  assert.equal(pdGdkState(root), "done");
});

test("immediate renames move in place; templates moves to the one key variable", () => {
  const root = project();
  const added = addPdGdkEntries(root, { base: composedBase(root) });
  const servers = readJson(join(root, ".mcp.json")).mcpServers;
  assert.equal(added.mcpAdded, true);
  assert.deepEqual(added.renamed, [
    "asset-bank: renamed to pd-asset-bank",
    "templates: renamed to pd-code-templates",
  ]);
  assert.deepEqual(added.helpersSwapped, ["pd-code-templates"]);
  assert.ok(!("asset-bank" in servers) && !("templates" in servers));
  assert.equal(servers["pd-code-templates"].headersHelper, NEW_HELPER);
  assert.equal(servers["pd-code-templates"].headers.Authorization, `Bearer ${MCP_VAR}`);
  assert.deepEqual(servers["pd-asset-bank"], ASSET_BANK, "moved content unchanged");
  assert.deepEqual(servers[GDK_NEW], NEW_BASE.mcpServers[GDK_NEW]);
  assert.deepEqual(servers["game-design-knowledge"], OLD_GDK, "GDK old entries untouched");
  assert.deepEqual(servers["pd-gdk"], PD_GDK, "GDK old entries untouched");
});

test("a customized helper line is left alone", () => {
  const custom = { ...OLD_TEMPLATES, headersHelper: `${OLD_HELPER} --verbose` };
  const root = project({ templates: custom });
  const added = addPdGdkEntries(root, { base: composedBase(root) });
  assert.equal(
    readJson(join(root, ".mcp.json")).mcpServers["pd-code-templates"].headersHelper,
    `${OLD_HELPER} --verbose`,
  );
  assert.deepEqual(added.helpersSkipped, ["pd-code-templates"]);
  assert.ok(
    added.manual.some((l) => l.includes(NEW_HELPER)),
    added.manual.join("\n"),
  );
});

function canLink() {
  const dir = makeTempDir("pdgdk-link-");
  mkdirSync(join(dir, "target"), { recursive: true });
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"), "junction");
    return true;
  } catch {
    return false;
  }
}
const canSymlink = canLink();

test("the old directory is not deleted through a link that leaves the project", {
  skip: !canSymlink,
}, async () => {
  const root = project();
  const outside = makeTempDir("pdgdk-outside-");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "keep.txt"), "mine\n");
  const old = join(root, OLD_DIR_REL);
  rmSync(old, { recursive: true, force: true });
  symlinkSync(outside, old, "junction");
  const r = await sequence(root, pass);
  assert.ok(existsSync(old), "the link remains");
  assert.ok(existsSync(join(outside, "keep.txt")), "the outside file remains");
  assert.ok(
    r.lines.some((l) => l.includes(OLD_DIR_REL) && /outside/.test(l)),
    r.lines.join("\n"),
  );
});

test("an unverifiable probe (no key) is pending, and the update step still exits 0", () => {
  const root = project();
  const home = makeTempDir("pdgdk-home-");
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    PLAYDREAMS_MCP_TOKEN_FILE: join(home, "none", "pd-key.json"),
  });
  const r = spawnSync(process.execPath, [CLI, "--root", root], {
    windowsHide: true,
    env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readMigrations(root).gdkRename, "pending");
  assert.equal(readMigrations(root).gdkRenameProbe.status, "unverifiable");
  assert.ok(r.stdout.includes(`Fix: ${fixLine("missing")}`), r.stdout);
  assert.ok(existsSync(join(root, OLD_DIR_REL, "server.ts")));
  const status = spawnSync(process.execPath, [CLI, "--root", root, "--status"], {
    windowsHide: true,
    env,
    encoding: "utf8",
  });
  assert.match(status.stdout, /^\[mcp-rename\] gdkRename: pending, last probe unverifiable/);
});
