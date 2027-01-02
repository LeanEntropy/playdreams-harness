// END TO END, real temp dirs, a signed cut-down copy of this checkout (never the network): a web project switched
// to Godot by ONE command receives the Godot engine files, loses the web-only stock files, keeps (and
// names) the ones it changed, gets the stock commands, hooks and .codex/config.toml, and keeps
// its own rules in AGENTS.md. Then back to web for symmetry. Runs the target's OWN shipped engine-switch.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { installFresh } from "./engine-track-fixture.mjs";
import { hashContent } from "./install-into.mjs";
import { noVersionLine } from "./lib/engine-version.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { signedTestSource } from "./lib/update-release-testkit.mjs";

const WEB_STOCK = ".playdreams/engines/web/agent-extensions/_web-prototype-flow.md";
const WEB_MINE = ".playdreams/engines/web/agent-extensions/_phaser-engineering.md";
const SHARED_SEED = ".env.example";
const GODOT_EXT = ".playdreams/engines/godot/agent-extensions/coding-standards.md";
const GODOT_SERVER = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";
const GODOT_SKILL = ".playdreams/engines/godot/skills/boot-smoke/SKILL.md";
const SOURCE = smallSource(
  ".playdreams/scripts/engine-switch.mjs",
  ...[WEB_STOCK, WEB_MINE, GODOT_EXT, GODOT_SERVER, GODOT_SKILL],
);
const GAME_LINE = "Starfall — a falling-block puzzle (switch test).";

let target;
const P = (rel) => path.join(target, rel);
const read = (rel) => fs.readFileSync(P(rel), "utf8");
const has = (rel) => fs.existsSync(P(rel));
const src = (rel) => fs.readFileSync(path.join(SOURCE, rel), "utf8");
const runSwitch = (engine) => {
  try {
    const out = execFileSync(
      process.execPath,
      [
        P(".playdreams/scripts/engine-switch.mjs"),
        engine,
        "--source",
        signedTestSource(SOURCE, target),
      ],
      {
        windowsHide: true,
        cwd: target,
        encoding: "utf8",
        // Never the developer's Godot: a nonexistent GODOT_BIN, so no version is detected.
        env: {
          ...spawnEnvForTests(),
          FIGMA_PAT: "",
          GODOT_BIN: path.join(target, "no-godot.exe"),
          GODOT_EDITOR_PATH: "",
        },
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: `${e.stdout}${e.stderr}` };
  }
};

let toGodot;
let sharedBefore;
before(() => {
  target = installFresh("web", SOURCE);
  fs.appendFileSync(P(WEB_MINE), "\n<!-- my own Phaser notes -->\n");
  fs.appendFileSync(P(SHARED_SEED), "MY_OWN_KEY=1\n");
  sharedBefore = read(SHARED_SEED);
  fs.appendFileSync(P("AGENTS.md"), `\n${GAME_LINE}\n`);
  toGodot = runSwitch("godot");
});
after(() => fs.rmSync(target, { recursive: true, force: true }));

test("web -> godot: one command, exit 0, config records godot", () => {
  assert.equal(toGodot.code, 0, toGodot.out);
  const cfg = JSON.parse(read(".playdreams/config.json"));
  assert.equal(cfg.engine, "godot");
  assert.equal(cfg.engineVersions.godot, undefined, "no Godot detected: the version stays unset");
  assert.ok(toGodot.out.includes(noVersionLine("godot")), toGodot.out);
  assert.equal(cfg.engineVersion, undefined, "no legacy key");
});

test("web -> godot: the Godot engine files arrive", () => {
  for (const rel of [GODOT_EXT, GODOT_SERVER, ".playdreams/code-templates/README.md"])
    assert.ok(has(rel), `missing ${rel}`);
  assert.ok(has("autoloads/screenshot.gd"), "godot autoload seed missing");
});

test("web -> godot: web-only stock files go, a customized one is kept and named", () => {
  assert.ok(!has(WEB_STOCK), `${WEB_STOCK} should be removed`);
  assert.ok(has(WEB_MINE));
  assert.match(read(WEB_MINE), /my own Phaser notes/);
  assert.ok(toGodot.out.includes(WEB_MINE), `report must name ${WEB_MINE}:\n${toGodot.out}`);
});

test("web -> godot: a customized shared seed is untouched", () => {
  assert.equal(read(SHARED_SEED), sharedBefore);
});

test("web -> godot: the stock commands and the tool server's table come back", () => {
  for (const c of ["select-engine.md", "new-game.md", "civi.md"])
    assert.equal(
      hashContent(read(`.playdreams/commands/${c}`)),
      hashContent(src(`.playdreams/commands/${c}`)),
      `${c} is not the stock copy`,
    );
  assert.match(read(".codex/config.toml"), /^\[mcp_servers\.playdreams\]/m);
  assert.ok(has(".agents/skills/boot-smoke/SKILL.md"), "godot skills not projected");
});

test("web -> godot: AGENTS.md names the Godot rules and the project's own text stays", () => {
  const md = read("AGENTS.md");
  assert.ok(md.includes(GAME_LINE));
  assert.ok(md.includes("engines/godot/doctrine.md"));
  assert.ok(!md.includes("engines/web/"));
});

test("godot -> web: back on the track, Godot stock files gone, game region kept", () => {
  const back = runSwitch("web");
  assert.equal(back.code, 0, back.out);
  assert.equal(JSON.parse(read(".playdreams/config.json")).engine, "web");
  assert.ok(!has(GODOT_EXT) && !has(GODOT_SERVER), "godot stock files should be removed");
  assert.ok(has(WEB_STOCK), "web files should be back");
  assert.match(read(".codex/config.toml"), /^\[mcp_servers\.playdreams\]/m);
  assert.ok(!has(".agents/skills/boot-smoke/SKILL.md"), "godot skills should be gone");
  assert.ok(!has(".playdreams/commands/select-engine.md"), "web track ships no select-engine");
  const md = read("AGENTS.md");
  assert.ok(md.includes(GAME_LINE) && md.includes("engines/web/"));
  assert.equal(read(SHARED_SEED), sharedBefore);
});
