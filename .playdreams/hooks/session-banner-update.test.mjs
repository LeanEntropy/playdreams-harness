// The [update] line inside the real SessionStart banner pipeline (gather -> composeBanner ->
// fitSessionStart). The module's own rules are unit-tested in scripts/update-check.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { UPDATE_CHECK_CACHE } from "../scripts/update-check.mjs";
import { fitSessionStart, PART_CLASS } from "./banner-fit.mjs";
import { composeBanner, gather } from "./session-banner.mjs";
import { resolveSessionInput } from "./session-dispatch.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
const NOW = new Date("2026-10-13T12:00:00.000Z");

function project(latest) {
  const root = makeTempDir("banner-update-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/template-manifest.json"),
    JSON.stringify({ templateVersion: "1.153.0" }),
  );
  writeFileSync(
    join(root, UPDATE_CHECK_CACHE),
    JSON.stringify({ latest, checkedAt: new Date(NOW.getTime() - 60_000).toISOString() }),
  );
  return root;
}

test("gather: a newer cached version prints the [update] line right under [harness]", () => {
  const root = project("1.154.0");
  try {
    const parts = gather(root, NOW, {}, { sessionId: "s1", source: "startup" });
    assert.equal(
      parts.updateAvailable,
      "[update] New PlayDreams Harness version available: v1.154.0 (you have v1.153.0). To update, run /update-playdreams-harness",
    );
    const out = fitSessionStart(parts);
    assert.match(out, /^\[harness\] v1\.153\.0\n\n\[update\] New PlayDreams/);
    assert.equal(PART_CLASS.updateAvailable, "offer");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: once per session, silent on compact, and absent without a session (/game-status)", () => {
  const root = project("1.154.0");
  try {
    assert.equal(gather(root, NOW).updateAvailable, undefined, "no session -> no check");
    const s = { sessionId: "s1", source: "startup" };
    assert.ok(gather(root, NOW, {}, s).updateAvailable);
    assert.equal(gather(root, NOW, {}, s).updateAvailable, undefined);
    const compact = { sessionId: "s9", source: "compact" };
    assert.equal(gather(root, NOW, {}, compact).updateAvailable, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: same version is silent", () => {
  const root = project("1.153.0");
  try {
    assert.equal(gather(root, NOW, {}, { sessionId: "s1" }).updateAvailable, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: [update] sits between [harness] and the scope section", () => {
  const out = composeBanner({
    harnessVersion: "[harness] v1",
    updateAvailable: "[update] x",
    scopeSummary: "stage: intake",
  });
  assert.equal(
    out,
    "[harness] v1\n\n[update] x\n\n=== SCOPE STATE (gate ledger) ===\nstage: intake",
  );
});

test("resolveSessionInput: reads session_id and source from the hook payload", async () => {
  const stdin = Readable.from([JSON.stringify({ session_id: "abc", source: "resume" })]);
  assert.deepEqual(await resolveSessionInput({ stdin, env: {} }), {
    sessionId: "abc",
    source: "resume",
  });
  const empty = Readable.from(["{}"]);
  assert.deepEqual(await resolveSessionInput({ stdin: empty, env: {} }), {
    sessionId: null,
    source: null,
  });
});
