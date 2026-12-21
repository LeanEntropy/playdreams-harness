// postInstallSmoke: refresh, ready, the compile settles, THEN a one-op batch through whichever path the
// plugin offers. Live plugin 2.0.1 (2026-12-02): the reflection-only probe always failed on 1.x+ (no
// reflection tools) and ran before the compile finished.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as tn from "./tool-names.mjs";
import { postInstallSmoke } from "./install.mjs";

function deps({ listed = ["csharp-exec", "rql-mutate", "rql-query"], compiling = 2, batchOk = true } = {}) {
  const log = [];
  let busy = compiling;
  const client = {
    call: async (tool, args) => {
      if (tool === "rql-query") {
        const c = busy-- > 0;
        log.push(`state:${c}`);
        return { kind: "success", data: `isPlaying|isPaused|isCompiling\nfalse|false|${c}` };
      }
      log.push(`call:${tool}`);
      return { kind: "success", data: args };
    },
    waitForReady: async () => {
      log.push("ready");
      return { ok: true };
    },
  };
  const toolNames = {
    ...tn,
    discoverTools: async () => new Set(listed),
    waitIdle: (c, o, l) => tn.waitIdle(c, o, l, { intervalMs: 0 }),
  };
  const batch = async (_t, ops) => {
    log.push(`batch:${ops.map((o) => o.op).join(",")}`);
    return batchOk ? { ok: true, via: "script-execute" } : { ok: false, via: "script-execute", error: "no-result" };
  };
  return { log, d: { client, toolNames, batch } };
}

test("a 1.x+ plugin: the batch smoke runs only after the compile settles, and passes", async () => {
  const { log, d } = deps();
  const r = await postInstallSmoke("/game", d);
  assert.deepEqual(r, { ok: true, via: "script-execute" });
  assert.deepEqual(log, [
    "call:rql-mutate",
    "ready",
    "state:true",
    "state:true",
    "state:false",
    "state:false",
    "state:false",
    "batch:scene-roots",
  ]);
});

test("a failed batch smoke is a failure with its reason", async () => {
  const { d } = deps({ batchOk: false });
  const r = await postInstallSmoke("/game", d);
  assert.equal(r.ok, false);
  assert.match(r.reason, /batch smoke failed via script-execute: no-result/);
});

test("no refresh tool listed: skipped, no batch sent", async () => {
  const { log, d } = deps({ listed: ["rql-query"] });
  const r = await postInstallSmoke("/game", d);
  assert.equal(r.ok, false);
  assert.ok(!log.some((l) => l.startsWith("batch:")));
  process.exitCode = 0; // refreshAssets' fail() sets it; this case is expected
});
