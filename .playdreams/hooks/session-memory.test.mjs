import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { datedMemory, SESSION_NOTES } from "../scripts/paths.mjs";
import { memoryContext } from "./session-memory.mjs";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "session-memory.mjs");
const root = () => makeTempDir("session-memory-");
const put = (r, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true });
  fs.writeFileSync(path.join(r, rel), text);
};

test("memoryContext injects MEMORY.md, session notes and today's log, nothing else", () => {
  const r = root();
  const now = new Date("2026-10-17T12:00:00Z");
  put(r, "MEMORY.md", "- the game is space golf\n");
  put(r, SESSION_NOTES, "Working on the putter.\n");
  put(r, datedMemory("2026-10-17"), "today: aimed the camera\n");
  const out = memoryContext(r, now);
  assert.match(out, /=== GAME MEMORY \(permanent facts\) ===\n- the game is space golf/);
  assert.match(out, /=== SESSION NOTES \(current status\) ===\nWorking on the putter\./);
  assert.match(out, /=== SESSION LOG: 2026-10-17 ===/);
  assert.doesNotMatch(out, /SCOPE STATE|\[offers\]|\[companion\]/);
  fs.rmSync(r, { recursive: true, force: true });
});

test("memoryContext is empty for a project with no memory yet", () => {
  const r = root();
  assert.equal(memoryContext(r), "");
  fs.rmSync(r, { recursive: true, force: true });
});

test("the hook process exits 0 and prints the memory, with telemetry autosend off", () => {
  const r = root();
  put(r, "MEMORY.md", "- fact\n");
  const out = execFileSync(process.execPath, [HOOK], {
    windowsHide: true,
    input: "{}",
    encoding: "utf8",
    env: { ...process.env, HARNESS_PROJECT_DIR: r, HARNESS_TELEMETRY_AUTOSEND: "off" },
  });
  assert.match(out, /=== GAME MEMORY/);
  fs.rmSync(r, { recursive: true, force: true });
});
