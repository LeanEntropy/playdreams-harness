// @policy-test
// Reads the shipped web settings seed as the stock case.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { wakeReport } from "./studio-wake-doctor.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SEED = readFileSync(join(ROOT, ".playdreams/engines/web/settings.json"), "utf8");

function project(settings, local) {
  const root = makeTempDir("wake-doc-");
  mkdirSync(join(root, ".claude"));
  if (settings != null) writeFileSync(join(root, ".claude/settings.json"), settings);
  if (local) writeFileSync(join(root, ".claude/settings.local.json"), JSON.stringify(local));
  return root;
}
const REWAKE = 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/studio-rewake.mjs"';

test("a stock seed is ok", () => {
  const root = project(SEED);
  try {
    const r = wakeReport(root);
    assert.deepEqual(r.problems, []);
    assert.equal(r.ok, true);
    assert.deepEqual(r.events, { Stop: true, SessionStart: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a synchronous local copy disables the waiter and is named, with the legacy tool", () => {
  const local = {
    hooks: {
      Stop: [{ matcher: "", hooks: [{ type: "command", command: REWAKE, timeout: 600 }] }],
      SessionStart: [
        { matcher: "", hooks: [{ type: "command", command: "node tools/jen-track-session.mjs" }] },
      ],
    },
  };
  const root = project(SEED, local);
  try {
    const r = wakeReport(root);
    assert.equal(r.ok, false);
    assert.equal(r.events.Stop, false);
    const text = r.problems.join("\n");
    assert.match(text, /without asyncRewake.*settings\.local\.json/);
    assert.match(text, /timeout below 43260/);
    assert.match(text, /repeats studio-rewake on Stop/);
    assert.match(text, /studio-jen\.mjs migrate/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no settings at all: every problem named, never throws", () => {
  const root = project(null);
  try {
    const r = wakeReport(root);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => /missing or unreadable/.test(p)));
    assert.ok(r.problems.some((p) => /not registered on Stop/.test(p)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
