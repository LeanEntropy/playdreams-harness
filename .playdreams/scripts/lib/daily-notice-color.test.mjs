// The on-screen notice colour: a bright "●" marker and a bold "PlayDreams" label replace the
// "[PlayDreams]" prefix (pink: bright magenta; red when escalated); NO_COLOR gives the plain text.
// Proven at the unit level and through the REAL SessionStart / Stop dispatchers as child processes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveHarnessVersion } from "../harness-status.mjs";
import {
  colorNotice,
  FORCED_TEXT,
  noticeText,
  sessionStartNotice,
  stopNotice,
} from "./daily-notice.mjs";
import { writeStamp } from "./notice-stamp.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const HOOKS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "hooks");
const NOW = new Date(2026, 10, 14, 10, 0).getTime();
const P = "\x1b[95m●\x1b[0m \x1b[1;95mPlayDreams\x1b[0m";
const R = "\x1b[91m●\x1b[0m \x1b[1;91mPlayDreams\x1b[0m";
const UPDATE = { latest: "1.3.0", installed: "1.2.0", behind: 2, security: false };
const plain = { update: { ...UPDATE, escalated: false }, migration: null };
const escalated = { update: { ...UPDATE, escalated: true }, migration: null };

function tree(files = {}) {
  const root = makeTempDir("pd-dn-color-");
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}
const rm = (p) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

test("colorNotice: pink on every line, red when escalated, NO_COLOR (even empty) plain", () => {
  const two = noticeText({ ...plain, migration: { version: "1.2.0" } });
  assert.equal(colorNotice(two, { env: {} }), two.replaceAll("[PlayDreams]", P));
  assert.equal(
    colorNotice(FORCED_TEXT, { escalated: true, env: {} }),
    FORCED_TEXT.replace("[PlayDreams]", R),
  );
  assert.equal(colorNotice(two, { env: { NO_COLOR: "" } }), two);
  assert.equal(colorNotice(two, { env: { NO_COLOR: "1" } }), two);
  assert.equal(colorNotice(null, { env: {} }), null);
});

test("sessionStartNotice: escalated update is red; NO_COLOR is plain", async () => {
  const opts = { source: "startup", now: NOW, env: {}, pending: escalated };
  const root = tree();
  try {
    const want = noticeText(escalated);
    assert.equal(await sessionStartNotice(root, opts), want.replace("[PlayDreams]", R));
    assert.equal(await sessionStartNotice(root, { ...opts, env: { NO_COLOR: "1" } }), want);
  } finally {
    rm(root);
  }
});

test("stopNotice: plain update is pink", async () => {
  const root = tree();
  try {
    writeStamp(root, { idleMs: 5_000_000 });
    const opts = { now: NOW, env: {}, pending: plain, spawnRefresh: () => {} };
    assert.equal(await stopNotice(root, opts), noticeText(plain).replace("[PlayDreams]", P));
  } finally {
    rm(root);
  }
});

// Spawned dispatchers: the parent's NO_COLOR / HARNESS_NOTICE_FORCE never leak into a case.
const { NO_COLOR: _nc, HARNESS_NOTICE_FORCE: _nf, ...BASE } = process.env;
const cases = (extra) => [
  [{ ...BASE, ...extra }, colorNotice(FORCED_TEXT, { env: {} })],
  [{ ...BASE, ...extra, NO_COLOR: "1" }, FORCED_TEXT],
];
const run = (hook, cwd, env) =>
  spawnSync(process.execPath, [join(HOOKS, hook)], {
    windowsHide: true,
    cwd,
    input: "{}",
    encoding: "utf8",
    env,
  });

test("SessionStart dispatcher: coloured systemMessage unless NO_COLOR; context never coloured", () => {
  const root = tree({ "MEMORY.md": "- the game is a mahjong roguelike\n" });
  try {
    const extra = {
      HARNESS_PROJECT_DIR: root,
      HARNESS_NOTICE_FORCE: "1",
      HARNESS_ENGINE_AUTORECONCILE: "false",
      HARNESS_TELEMETRY_AUTOSEND: "false",
    };
    for (const [env, want] of cases(extra)) {
      const r = run("session-dispatch.mjs", root, env);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.systemMessage, want);
      assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
      assert.match(out.hookSpecificOutput.additionalContext, /mahjong roguelike/);
      assert.ok(
        !out.hookSpecificOutput.additionalContext.includes("\x1b"),
        "no escapes in context",
      );
    }
  } finally {
    rm(root);
  }
});

test("Stop dispatcher: non-blocking coloured systemMessage unless NO_COLOR", () => {
  const version = resolveHarnessVersion(resolve(HOOKS, "..", ".."));
  const root = tree({
    ".playdreams/harness-version.json": JSON.stringify({ version }),
    ".playdreams/var/state/post-steps.json": JSON.stringify({ ok: true, commit: null }),
  });
  try {
    for (const [env, want] of cases({
      HARNESS_NOTICE_FORCE: "1",
      HARNESS_TELEMETRY_AUTOSEND: "false",
    })) {
      const r = run("stop-dispatch.mjs", root, env);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.decision, undefined, "a notice never blocks the turn");
      assert.ok(out.systemMessage.includes(want), out.systemMessage);
    }
  } finally {
    rm(root);
  }
});
