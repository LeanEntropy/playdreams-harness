// Reopening Jen resumes her last conversation, but only one Claude Code still has. A saved session
// whose transcript is gone (deleted, rotated, another config dir) made `claude --resume=<id>` fail
// in the new window and Jen never came up, silently. The open now checks the transcript first:
// gone → a fresh session, and the result says so (resumeDropped).
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { jenOpen } from "./studio-jen.mjs";
import { claudeTranscriptGone, withLock } from "./studio-jen-state.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const OLD = "11111111-2222-4333-8444-555555555555";
const resolve = (c) => (c === "xterm" ? `/abs/${c}` : null);

/** A repo whose Jen session has ended, and a Claude config dir with (or without) its transcript. */
function exitedJen({ transcript }) {
  const root = makeTempDir("jen-resume-");
  const cfg = join(root, "claude-config");
  const proj = join(cfg, "projects", "C--some-studio-home");
  mkdirSync(proj, { recursive: true });
  const tp = join(proj, `${OLD}.jsonl`);
  if (transcript) writeFileSync(tp, "{}\n");
  const r = withLock(root, (s) => ({
    state: { ...s, generation: 1, observed: { generation: 1, sessionId: OLD, transcriptPath: tp } },
    result: 1,
  }));
  assert.equal(r.ok, true);
  const env = { DISPLAY: ":0", CLAUDE_CONFIG_DIR: cfg };
  return { root, cfg, tp, env };
}

const open = (root, env, extra = {}) =>
  jenOpen(root, { dryRun: true, config: {}, platform: "linux", env, resolve, ...extra });

test("a gone transcript is detected; an existing one, or one moved under projects/, is not", () => {
  const t = exitedJen({ transcript: false });
  try {
    assert.equal(claudeTranscriptGone(OLD, t.tp, { env: t.env }), true);
    assert.equal(claudeTranscriptGone(OLD, null, { env: t.env }), true);
    writeFileSync(t.tp, "{}\n");
    assert.equal(claudeTranscriptGone(OLD, t.tp, { env: t.env }), false);
    // Recorded path stale, but the conversation is still under the config dir's projects/.
    assert.equal(claudeTranscriptGone(OLD, join(t.root, "elsewhere.jsonl"), { env: t.env }), false);
    // No projects dir to look in and no recorded path: cannot tell, so never drop a resume.
    const none = { CLAUDE_CONFIG_DIR: join(t.root, "missing") };
    assert.equal(claudeTranscriptGone(OLD, null, { env: none }), false);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test("reopen resumes the saved conversation while its transcript exists", async () => {
  const t = exitedJen({ transcript: true });
  try {
    const r = await open(t.root, t.env);
    assert.equal(r.ok, true);
    assert.equal(r.argv[0], `--resume=${OLD}`);
    assert.equal(r.resumeDropped, undefined);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test("reopen with the saved conversation gone starts fresh and says so", async () => {
  const t = exitedJen({ transcript: false });
  try {
    const r = await open(t.root, t.env);
    assert.equal(r.ok, true);
    assert.match(r.argv[0], /^--session-id=[0-9a-f-]{36}$/, "a fresh session, not --resume");
    assert.notEqual(r.argv[0], `--session-id=${OLD}`);
    assert.equal(r.resumeDropped?.sessionId, OLD);
    assert.match(r.resumeDropped.line, /no longer exists.*fresh/i);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});

test("an explicit resume id is the caller's choice and is used as given", async () => {
  const t = exitedJen({ transcript: false });
  try {
    const r = await open(t.root, t.env, { resumeId: OLD });
    assert.equal(r.ok, true);
    assert.equal(r.argv[0], `--resume=${OLD}`);
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
});
