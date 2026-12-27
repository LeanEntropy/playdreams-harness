// /art-studio: one command opens the Art Studio (Gallery) and the dedicated Jen session. Typing it is
// the user's yes, so the command never relays studio_open's `jen.ask`; a live or starting Jen is
// never opened twice; a dedicated Jen owns the studio chat (jen-tools.mjs withJenStatus forces
// listener.spawn false for a running Jen; jen-tools.test.mjs), so the background listener is the
// fallback only when her open fails. It runs only what its allowed-tools name, and it ships
// wherever /playdreams-keys does (every track and the art profile).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JEN_ASK } from "./jen-tools.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const CMD = ".claude/commands/art-studio.md";
const text = read(CMD);
const [, front, body] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text) ?? [];

const allowed = () =>
  (/^allowed-tools:\s*(.*)$/m.exec(front)?.[1] ?? "")
    .split(/,\s*(?=Bash\(|mcp__|ToolSearch|Agent)/)
    .map((s) => s.trim());

test("/art-studio allows exactly the open, Jen, listener-fallback and ToolSearch tools it runs", () => {
  const P = '"${CLAUDE_PROJECT_DIR}/.playdreams/scripts';
  assert.deepEqual(allowed().sort(), [
    "Agent",
    `Bash(node ${P}/studio-jen.mjs" open)`,
    `Bash(node ${P}/studio-jen.mjs" status --json)`,
    `Bash(node ${P}/studio-listener.mjs" spawn)`,
    `Bash(node ${P}/studio.mjs" open --route gallery)`,
    `Bash(node ${P}/telemetry.mjs" tool-run *)`,
    "ToolSearch",
    "mcp__playdreams__studio_jen_open",
    "mcp__playdreams__studio_jen_status",
    "mcp__playdreams__studio_open",
  ]);
  assert.match(front, /^description: .*Art Studio.*Jen/m);
  assert.match(
    body,
    /^!`node "\$\{CLAUDE_PROJECT_DIR\}\/\.playdreams\/scripts\/telemetry\.mjs" tool-run --via command --name art-studio`$/m,
  );
});

test("/art-studio opens the Gallery, then Jen's session without asking", () => {
  assert.match(body, /`studio_open`/);
  assert.doesNotMatch(body, /route: "keys"|--route keys/, "the Gallery, not the Keys page");
  assert.match(body, /studio\.mjs" open --route gallery/);
  assert.ok(
    body.indexOf("studio_open") < body.indexOf("studio_jen_open"),
    "studio first, then Jen",
  );
  assert.match(body, /\/art-studio IS the user's yes/);
  assert.match(body, /never (put|ask) .*`jen\.ask`/i);
  assert.ok(!body.includes(JEN_ASK), "the Jen question is never quoted for relay");
  assert.match(body, /studio-jen\.mjs" open`/);
  assert.match(body, /`manual`/, "a failed open reports the manual instruction");
});

test("/art-studio never opens a second Jen; the listener is only the fallback when she fails", () => {
  assert.match(body, /`jen\.running`/);
  assert.match(body, /live.*starting|starting.*live/);
  assert.match(body, /do not open a second/i);
  assert.match(body, /Only if Jen's open\s+failed/);
  assert.match(body, /studio-listener\.mjs" spawn`/);
  assert.match(body, /`"spawn": true`[\s\S]*`agent` object to the Agent tool unchanged/);
  assert.match(body, /never spawn it while Jen is running\s+or starting/i);
  const fallback = body.indexOf('studio-listener.mjs" spawn');
  assert.ok(fallback > body.indexOf("studio_jen_open"), "the listener comes after Jen's open");
});

test("/art-studio reports in at most three lines and never prints a URL", () => {
  assert.match(body, /at most three short lines/);
  assert.match(body, /"The studio is open in your browser\."/);
  assert.match(body, /never print a URL/i);
  assert.match(body, /own terminal window/);
});

test("/art-studio ships wherever /playdreams-keys does", () => {
  const manifest = JSON.parse(read(".playdreams/template-manifest.json"));
  assert.ok(manifest.managed.files.includes(CMD), "template-manifest managed.files");
  assert.ok(
    JSON.parse(read(".playdreams/engines/web/track.json")).commands.includes("art-studio.md"),
  );
  assert.ok(read(".playdreams/profiles/art/profile.json").includes(`"${CMD}"`), "art profile");
  // The art profile's pinned file set (a dev-only fixture) is checked by install-profile-art.test.mjs.
});
