// /playdreams-keys: studio_open lands on the Keys page (route keys), an offline studio_open falls back to
// the studio CLI (never a dead end), the CLI parses --section, and a saved key names the
// requiresEnv servers it gates (from the sources, not .mcp.json).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { recomposeNote } from "../sprite-studio-assets/keys-edit.js";
import {
  ENDED_TEXT,
  renderPdSignin,
  signedInAs,
  trialBanner,
} from "../sprite-studio-assets/settings-pd-signin.js";
import { parseArgs } from "../studio.mjs";
import { toolsFor } from "./action-registry.mjs";
import { serversGatedBy } from "./env-mcp-gated.mjs";
import { fallbackCommand, openViaCli } from "./studio-cli-fallback.mjs";
import { addStoreIgnore } from "./studio-store-heal.mjs";
import { STUDIO_CORE_ACTIONS } from "./studio-tools.mjs";

const studioOpen = STUDIO_CORE_ACTIONS.find((e) => e.name === "studio_open");
const deps = (urls) => ({
  ctx: { port: 4321 },
  bootstrap: { issue: () => "c".repeat(40) },
  opener: (u) => urls.push(u),
});

test("studio_open route keys (or section keys, old or new spelling) lands on the Keys page", async () => {
  for (const args of [
    { route: "keys" },
    { section: "keys" },
    { route: "settings", section: "keys" },
  ]) {
    const urls = [];
    const r = await studioOpen.handler(args, deps(urls));
    const u = new URL(urls[0]);
    assert.equal(u.pathname, "/art-studio/keys");
    assert.equal(u.hash, "");
    assert.equal(r.tab, "keys");
    assert.ok(!JSON.stringify(r).includes("http"), "no URL in the result");
  }
  const urlsAi = [];
  const ai = await studioOpen.handler({ section: "ai" }, deps(urlsAi));
  assert.deepEqual([new URL(urlsAi[0]).hash, ai.tab, ai.section], ["#ai", "keys", "ai"]);
  assert.deepEqual(studioOpen.schema.properties.section.enum, [
    "keys",
    "playdreams",
    "engine",
    "platforms",
    "ai",
    "jen",
    "civcharts",
    "services",
    "tools",
    "custom",
  ]);
  assert.ok(studioOpen.schema.properties.route.enum.includes("keys"));
  const urls = [];
  const r = await studioOpen.handler({}, deps(urls));
  assert.equal(new URL(urls[0]).hash, "", "no section, no anchor");
  assert.equal(r.tab, "gallery");
});

const offlineTool = (openFallback) => {
  const forward = async () => {
    throw Object.assign(new Error("down"), { code: "NO_HOST" });
  };
  return toolsFor({ forward, actions: [studioOpen], git: false, openFallback })[0];
};

test("an offline studio_open starts the studio CLI instead of a dead end", async () => {
  const seen = [];
  const ok = await offlineTool(async (a) => {
    seen.push(a);
    return { opened: true, via: "studio-cli" };
  }).handler({ route: "settings", section: "keys" });
  assert.equal(ok.via, "studio-cli");
  assert.deepEqual(seen, [{ route: "settings", section: "keys" }]);
  const text = (r) => JSON.stringify(r);
  // Declined (the runtime is still starting) or failed: the error names the exact fallback command.
  const CMD = /node \.playdreams\/scripts\/studio\.mjs open --route keys/;
  for (const fb of [() => null, undefined]) {
    assert.match(text(await offlineTool(fb).handler({ section: "keys" })), CMD);
  }
  // A fallback that failed passes its own error on (openViaCli's names the command too).
  const failed = await offlineTool(async () => {
    throw new Error("could not open: run it by hand");
  }).handler({ section: "keys" });
  assert.match(text(failed), /could not open: run it by hand/);
});

test("fallbackCommand names the route and section", () => {
  assert.equal(fallbackCommand({}), "node .playdreams/scripts/studio.mjs open");
  assert.equal(
    fallbackCommand({ section: "keys" }),
    "node .playdreams/scripts/studio.mjs open --route keys",
  );
  assert.equal(
    fallbackCommand({ route: "settings", section: "keys" }),
    "node .playdreams/scripts/studio.mjs open --route keys",
  );
  assert.equal(
    fallbackCommand({ section: "platforms" }),
    "node .playdreams/scripts/studio.mjs open --route keys --section platforms",
  );
});

function fakeChild({ write, exitCode }) {
  return (cmd, argv, opts) => {
    const c = new EventEmitter();
    c.argv = argv;
    c.unref = () => {};
    setTimeout(() => {
      if (write) writeFileSync(join(opts.cwd, ".playdreams/var/tmp/studio-cli.log"), write);
      if (exitCode !== undefined) c.emit("exit", exitCode);
    }, 10);
    fakeChild.last = { cmd, argv, opts };
    return c;
  };
}

test("openViaCli waits for the CLI's open line; a CLI that exits names the command", async () => {
  const root = makeTempDir("pd-keys-cli-");
  const r = await openViaCli(
    root,
    { section: "keys" },
    {
      spawnImpl: fakeChild({ write: "The studio is open in your browser (port 1).\n" }),
      stepMs: 10,
    },
  );
  assert.deepEqual([r.opened, r.tab, r.section, r.via], [true, "keys", "keys", "studio-cli"]);
  const { argv, opts } = fakeChild.last;
  assert.deepEqual(argv.slice(1), ["open", "--route", "keys"]);
  assert.equal(opts.detached, true);
  assert.equal(opts.windowsHide, true);
  await assert.rejects(
    openViaCli(root, { section: "keys" }, { spawnImpl: fakeChild({ exitCode: 1 }), stepMs: 10 }),
    /studio\.mjs open --route keys/,
  );
});

test("studio.mjs parseArgs: --route keys; --section implies keys; a wrong section or route is refused", () => {
  assert.deepEqual(parseArgs(["open", "--route", "keys"]), { cmd: "open", route: "keys" });
  assert.deepEqual(parseArgs(["open", "--section", "keys"]), {
    cmd: "open",
    route: "keys",
    section: "keys",
  });
  assert.deepEqual(parseArgs(["open", "--route=settings", "--section=keys"]).route, "keys");
  assert.equal(parseArgs(["open", "--section", "ai"]).section, "ai");
  assert.match(parseArgs(["open", "--section", "nope"]).error, /unknown section/);
  assert.match(parseArgs(["open", "--route", "gallery", "--section", "keys"]).error, /Keys page/);
  assert.deepEqual(parseArgs(["open"]), { cmd: "open", route: "gallery" });
});

function project({ base, user, engine = "godot" }) {
  const root = makeTempDir("pd-keys-gated-");
  mkdirSync(join(root, ".playdreams", "engines", engine), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine, editorBridge: "none" }),
  );
  writeFileSync(join(root, ".playdreams/mcp-base.json"), JSON.stringify({ mcpServers: base }));
  writeFileSync(
    join(root, `.playdreams/engines/${engine}/mcp.json`),
    JSON.stringify({ mcpServers: {} }),
  );
  if (user)
    writeFileSync(join(root, ".playdreams/mcp-user.json"), JSON.stringify({ mcpServers: user }));
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: {} })); // composed without them
  return root;
}

test("serversGatedBy reads requiresEnv from mcp-base and mcp-user, not the current .mcp.json", () => {
  const root = project({
    base: {
      "framelink-figma": { command: "node", requiresEnv: ["FIGMA_PAT"] },
      ctx: { command: "x" },
    },
    user: { mine: { command: "y", requiresEnv: ["MY_KEY", "FIGMA_PAT"] } },
  });
  const compose = ({ root: r }) => {
    const base = JSON.parse(String(readFileSync(join(r, ".playdreams/mcp-base.json"))));
    const user = JSON.parse(String(readFileSync(join(r, ".playdreams/mcp-user.json"))));
    return { mcpServers: { ...base.mcpServers, ...user.mcpServers } };
  };
  assert.deepEqual(serversGatedBy(root, ["FIGMA_PAT"], { compose }), ["framelink-figma", "mine"]);
  assert.deepEqual(serversGatedBy(root, ["MY_KEY"], { compose }), ["mine"]);
  assert.deepEqual(serversGatedBy(root, ["OTHER"], { compose }), []);
  assert.deepEqual(serversGatedBy(root, [], { compose }), []);
  assert.deepEqual(
    serversGatedBy(root, ["FIGMA_PAT"], {
      compose: () => {
        throw new Error("x");
      },
    }),
    [],
  );
});

test("serversGatedBy on the shipped sources: FIGMA_PAT gates framelink-figma", () => {
  const repo = join(import.meta.dirname, "..", "..", "..");
  assert.deepEqual(serversGatedBy(repo, ["FIGMA_PAT"]), ["framelink-figma"]);
});

test("the Keys save note says to rebuild .mcp.json and restart", () => {
  assert.equal(recomposeNote([]), "");
  assert.match(
    recomposeNote(["framelink-figma"]),
    /framelink-figma.*mcp-build\.mjs.*restart Claude Code/,
  );
});

const DAY = 864e5;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const trial = (daysLeft, callsLeft, over = {}) => ({
  daysLeft,
  callsLeft,
  callsCap: 1500,
  dailyCap: 300,
  expiresAt: new Date(NOW + daysLeft * DAY).toISOString(),
  ended: false,
  ...over,
});
const inHours = (h) => new Date(NOW + h * 36e5).toISOString();

test("trial banner: names the limit that runs out first, days or calls", () => {
  // 1,140 calls at 300 a day last 3.8 days, under the 5 days left: calls first.
  const calls = trialBanner(trial(5, 1140), NOW);
  assert.equal(calls.text, "You're on a free trial: 1,140 calls or 5 days left.");
  assert.equal(calls.first, "calls");
  assert.equal(calls.share, 1140 / 1500);
  const days = trialBanner(trial(3, 1500), NOW);
  assert.equal(days.text, "You're on a free trial: 3 days or 1,500 calls left.");
  assert.equal(days.first, "days");
  const one = trialBanner(trial(1, 1500, { expiresAt: inHours(20) }), NOW);
  assert.equal(one.text, "You're on a free trial: 1 day or 1,500 calls left.");
});

test("trial banner: neutral, amber at 2 days or 20%, red in the last 24 hours or 5%, ended", () => {
  const lvl = (t) => trialBanner(t, NOW).level;
  assert.equal(lvl(trial(5, 1140)), "neutral");
  assert.equal(lvl(trial(3, 301)), "neutral", "just over 20% of calls");
  assert.equal(lvl(trial(2, 1500)), "amber", "2 days left");
  assert.equal(lvl(trial(5, 300)), "amber", "20% of calls left");
  assert.equal(lvl(trial(2, 76, { expiresAt: inHours(25) })), "amber", "25 hours, 5.1%");
  assert.equal(lvl(trial(1, 1500, { expiresAt: inHours(24) })), "red", "last 24 hours");
  assert.equal(lvl(trial(5, 75)), "red", "5% of calls left");
  const ended = trialBanner(trial(0, 0, { ended: true }), NOW);
  assert.deepEqual([ended.level, ended.text], ["ended", ENDED_TEXT]);
});

test("Keys screen states: signed out, trial banner, connected, key from the env file", () => {
  const consent = "Sign in with your GitHub CLI login: sends your GitHub CLI token to the host";
  const out = renderPdSignin({ view: { state: "signed-out", silent: "gh", consent } }, true);
  assert.match(out, /Sign in to PlayDreams/);
  assert.match(out, /Free with Google or GitHub/);
  assert.match(out, /GitHub CLI token to the host/, "the gh consent line under the button");
  assert.ok(!out.includes("username"), "the username box is gone");
  const noGh = renderPdSignin({ view: { state: "signed-out", silent: null } }, true);
  assert.ok(!noGh.includes("GitHub CLI token"));
  const view = { state: "trial", trial: trial(5, 1140), consent: "gh line" };
  const t = renderPdSignin({ view, now: NOW }, true);
  assert.match(t, /st-trial-neutral/);
  assert.match(t, /Keep my access: sign in with Google or GitHub \(about 10 seconds\)/);
  assert.match(t, /Your work and settings stay as they are\./);
  assert.match(t, /gh line/);
  assert.match(t, /aria-valuenow="76"/, "the bar shows the share of calls left");
  for (const w of ["No time limit", "A higher daily quota", "all your machines", "one place"])
    assert.match(t, new RegExp(w));
  const ended = renderPdSignin({ view: { state: "trial", trial: { ended: true } } }, true);
  assert.match(ended, /Trial ended\. Local work continues/);
  assert.match(ended, /Keep my access/);
  const usage = { usedToday: 12, dailyLimit: 3000 };
  const who = { account: "Ada Lovelace", provider: "google", key_id: "ab12cd34", usage };
  const c = renderPdSignin({ view: { state: "connected", ...who } }, true);
  assert.match(c, /Signed in as <b>Ada Lovelace \(Google\)<\/b>/);
  assert.ok(!c.includes("free trial"), "the banner is replaced after sign-in");
  for (const a of ["Switch account", "Sign out of this device", "Manage devices", "12 of 3,000"])
    assert.match(c, new RegExp(a));
  assert.equal(
    signedInAs({ account: "ada", provider: "github", login: "ada" }),
    "ada (GitHub @ada)",
  );
  const fromEnv = renderPdSignin({ view: { state: "connected", ...who, source: ".env" } }, true);
  assert.match(fromEnv, /Active from \.env; it overrides the key file/);
  const bad = { state: "pending", url: "javascript:alert(1)", code: "AB-12" };
  assert.ok(!renderPdSignin({ view: bad }, true).includes('href="javascript'), "https only");
});

test("addStoreIgnore adds an absent store rule once and leaves a present one alone", () => {
  const root = makeTempDir("pd-keys-heal-");
  writeFileSync(join(root, ".gitignore"), "node_modules/");
  assert.equal(addStoreIgnore(root), true);
  assert.equal(addStoreIgnore(root), false, "present: never touched again");
});
