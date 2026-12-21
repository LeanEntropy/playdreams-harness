import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { readMode } from "../scripts/lib/permission-mode.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { run } from "./studio-session.mjs";

test("records the caller's permission mode by CLAUDE_PID and prints nothing outside Jen", async () => {
  const root = makeTempDir("ss-");
  try {
    const env = { CLAUDE_PROJECT_DIR: root, CLAUDE_PID: "321" };
    const out = await run({ permission_mode: "acceptEdits", source: "startup" }, { env });
    assert.equal(out, "");
    assert.equal(readMode(root, 321).mode, "acceptEdits");
    assert.equal(readMode(root, 321).source, "session-start");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only a launch credential calls the Jen tracker; a tracker failure prints nothing", async () => {
  const root = makeTempDir("ss-");
  try {
    let calls = 0;
    const track = async () => {
      calls++;
      return "brief";
    };
    await run({}, { env: { CLAUDE_PROJECT_DIR: root }, track });
    assert.equal(calls, 0);
    const env = { CLAUDE_PROJECT_DIR: root, PLAYDREAMS_STUDIO_LAUNCH: "1.abc" };
    assert.equal(await run({}, { env, track }), "brief");
    const boom = async () => {
      throw new Error("x");
    };
    assert.equal(await run({}, { env, track: boom }), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
