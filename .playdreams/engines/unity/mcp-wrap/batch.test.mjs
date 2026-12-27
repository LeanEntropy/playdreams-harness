import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import {
  BATCH_METHOD,
  ASSET_BATCH_METHOD,
  METHOD_ALLOW_LIST,
  methodKey,
  buildBatchRequest,
  buildAssetBatchRequest,
  buildReflectionArgs,
  checkOpsCap,
  readEnvelope,
  invokeEditorMethod,
  invokeScriptExecute,
  planBatchTools,
  batch,
} from "./batch.mjs";
import { UnityCapabilityError } from "./tool-names.mjs";

// ---- tool plan: no tool is called unless the editor listed it -------------------------------
const PRE = new Set(["script-execute", "reflection-method-call", "reflection-method-find"]);
const PRE_NO_REFLECT = new Set(["script-execute"]);
const MODERN = new Set(["csharp-exec", "script-execute", "rql-query"]);

test("planBatchTools: pre-1.0 uses the listed reflection tool, exec as fallback", () => {
  assert.deepEqual(planBatchTools(PRE), { reflect: "reflection-method-call", exec: "script-execute" });
  assert.deepEqual(planBatchTools(PRE_NO_REFLECT), { reflect: null, exec: "script-execute" });
  assert.deepEqual(planBatchTools(PRE, { wantReflection: false }), { reflect: null, exec: "script-execute" });
});

test("planBatchTools: a 1.x+ plugin goes straight to csharp-exec", () => {
  assert.deepEqual(planBatchTools(MODERN), { reflect: null, exec: "csharp-exec" });
});

test("planBatchTools: empty or null listing throws UnityCapabilityError", () => {
  for (const listed of [new Set(), null, new Set(["rql-query"])])
    assert.throws(() => planBatchTools(listed), UnityCapabilityError);
});

test("batch() dispatches only listed tools and nothing on refusal", async (t) => {
  const tmpDir = makeTempDir("mcpwrap-batch-plan-");
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const run = async (listed) => {
    const seen = [];
    const opts = {
      tag: "plan-test",
      tmpDir,
      discover: async () => listed,
      callFn: async (tool) => {
        seen.push(tool);
        return { kind: "failure", reason: "fake" };
      },
    };
    return { seen, run: () => batch("/proj", [{ op: "scene-roots" }], opts) };
  };
  const pre = await run(PRE);
  await pre.run();
  assert.deepEqual(pre.seen, ["reflection-method-call", "script-execute"]);
  const modern = await run(MODERN);
  const r = await modern.run();
  assert.deepEqual(modern.seen, ["csharp-exec"]);
  assert.equal(r.degradeReason, "reflection-not-listed");
  for (const listed of [new Set(), null]) {
    const refused = await run(listed);
    await assert.rejects(refused.run(), UnityCapabilityError);
    assert.deepEqual(refused.seen, [], "nothing dispatched");
  }
});

// ---- the allow-list is the security boundary — the JS side must byte-match the C# side ------
test("METHOD_ALLOW_LIST contains exactly the three owned C# methods, fully-qualified", () => {
  assert.deepEqual(
    [...METHOD_ALLOW_LIST].sort(),
    [
      "PlayDreams.Characters.Editor.CharacterPreview.RenderFile",
      "PlayDreams.MCP.Editor.McpAssetBatch.RunAssetBatchFile",
      "PlayDreams.MCP.Editor.McpBatch.RunBatchFile",
    ].sort(),
  );
});

test("methodKey renders {namespace}.{typeName}.{methodName} matching BATCH_METHOD/ASSET_BATCH_METHOD", () => {
  assert.equal(methodKey(BATCH_METHOD), "PlayDreams.MCP.Editor.McpBatch.RunBatchFile");
  assert.equal(methodKey(ASSET_BATCH_METHOD), "PlayDreams.MCP.Editor.McpAssetBatch.RunAssetBatchFile");
  assert.ok(METHOD_ALLOW_LIST.has(methodKey(BATCH_METHOD)));
  assert.ok(METHOD_ALLOW_LIST.has(methodKey(ASSET_BATCH_METHOD)));
});

test("invokeEditorMethod rejects any method not on the allow-list BEFORE issuing a call", async () => {
  const rogue = { namespace: "PlayDreams.MCP.Editor", typeName: "McpBatch", methodName: "DeleteEverything" };
  const r = await invokeEditorMethod("/proj", rogue, []);
  assert.equal(r.ok, false);
  assert.equal(r.callKind, "rejected");
  assert.equal(r.reason, "not-allow-listed");
});

// ---- request envelope builders ---------------------------------------------------------------
test("buildBatchRequest sets schemaVersion=1 and defaults dryRun/continueOnError to false", () => {
  const req = buildBatchRequest([{ op: "scene-roots" }]);
  assert.equal(req.schemaVersion, 1);
  assert.equal(req.dryRun, false);
  assert.equal(req.continueOnError, false);
  assert.deepEqual(req.ops, [{ op: "scene-roots" }]);
});

test("buildBatchRequest forwards dryRun/continueOnError overrides", () => {
  const req = buildBatchRequest([], { dryRun: true, continueOnError: true });
  assert.equal(req.dryRun, true);
  assert.equal(req.continueOnError, true);
});

test("buildAssetBatchRequest defaults batched=true (the Lever-4 convention)", () => {
  const req = buildAssetBatchRequest([{ op: "ensure-folder", path: "Assets/x" }]);
  assert.equal(req.batched, true);
  assert.equal(req.schemaVersion, 1);
});

test("buildAssetBatchRequest allows opting out of batching", () => {
  const req = buildAssetBatchRequest([], { batched: false });
  assert.equal(req.batched, false);
});

// ---- reflection-method-call arg shape ---------------------------------------------------------
test("buildReflectionArgs builds the exact filter/match-level shape reflection-method-call expects", () => {
  const args = buildReflectionArgs(BATCH_METHOD, [{ name: "inJsonPath", value: "/tmp/in.json" }]);
  assert.deepEqual(args.filter, { Namespace: "PlayDreams.MCP.Editor", TypeName: "McpBatch", MethodName: "RunBatchFile" });
  assert.equal(args.knownNamespace, true);
  assert.equal(args.typeNameMatchLevel, 5);
  assert.equal(args.methodNameMatchLevel, 5);
  assert.equal(args.parametersMatchLevel, 0);
  assert.equal(args.executeInMainThread, true);
  assert.deepEqual(args.inputParameters, [{ typeName: "System.String", name: "inJsonPath", value: "/tmp/in.json" }]);
});

// ---- the relay-10s op-count cap ----------------------------------------------------------------
test("checkOpsCap allows a batch at or under the default 50-op cap", () => {
  const ops = new Array(50).fill({ op: "scene-roots" });
  const r = checkOpsCap(ops, {});
  assert.equal(r.refused, false);
  assert.equal(r.cap, 50);
});

test("checkOpsCap refuses a batch over the default 50-op cap with a split-don't-retry message", () => {
  const ops = new Array(51).fill({ op: "scene-roots" });
  const r = checkOpsCap(ops, {});
  assert.equal(r.refused, true);
  assert.match(r.message, /split into/i);
  assert.match(r.message, /do NOT retry/i);
});

test("checkOpsCap honors opts.maxOps as a per-call override", () => {
  const ops = new Array(3).fill({ op: "scene-roots" });
  assert.equal(checkOpsCap(ops, { maxOps: 2 }).refused, true);
  assert.equal(checkOpsCap(ops, { maxOps: 5 }).refused, false);
});

test("checkOpsCap honors MCPWRAP_MAX_OPS at module-load time (documented, not directly mutable here)", () => {
  // MAX_OPS is computed once from the env at import time; verify the default path at least.
  const ops = new Array(50).fill({ op: "x" });
  assert.equal(checkOpsCap(ops).refused, false);
});

// ---- envelope parsing (readEnvelope) ------------------------------------------------------------
test("readEnvelope returns null for a missing file, an empty file, or invalid JSON", () => {
  assert.equal(readEnvelope(join(tmpdir(), "mcpwrap-test-does-not-exist.json")), null);

  const dir = makeTempDir("mcpwrap-batch-test-");
  try {
    const empty = join(dir, "empty.json");
    writeFileSync(empty, "");
    assert.equal(readEnvelope(empty), null);

    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{not json");
    assert.equal(readEnvelope(bad), null);

    const noSchema = join(dir, "no-schema.json");
    writeFileSync(noSchema, JSON.stringify({ ok: true }));
    assert.equal(readEnvelope(noSchema), null, "missing numeric schemaVersion -> not a valid envelope");

    const good = join(dir, "good.json");
    const envelope = { schemaVersion: 1, ok: true, results: [] };
    writeFileSync(good, JSON.stringify(envelope));
    assert.deepEqual(readEnvelope(good), envelope);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the C# exec fallback arm picks the exec tool the plugin lists ---------------------------
test("invokeScriptExecute sends through the listed exec tool (csharp-exec or script-execute)", async () => {
  for (const [listed, want] of [
    [["csharp-exec", "script-execute"], "csharp-exec"],
    [["script-execute"], "script-execute"],
  ]) {
    const seen = [];
    const r = await invokeScriptExecute("/proj", "C:\\in.json", "C:\\out.json", {
      discover: async () => new Set(listed),
      callFn: async (tool, args) => {
        seen.push(tool);
        assert.equal(args.isMethodBody, true);
        assert.match(args.csharpCode, /RunBatchFile\("C:\/in\.json", "C:\/out\.json"\)/);
        return { kind: "success", via: "direct" };
      },
    });
    assert.equal(r.ok, true);
    assert.deepEqual(seen, [want]);
  }
});

test("invokeScriptExecute refuses, sending nothing, when no exec tool is listed", async () => {
  let calls = 0;
  for (const discover of [async () => null, async () => new Set(["rql-query"])]) {
    const r = await invokeScriptExecute("/proj", "in", "out", {
      discover,
      callFn: async () => {
        calls++;
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.callKind, "refused");
    assert.match(r.message, /csharp-exec, script-execute/);
  }
  assert.equal(calls, 0);
});

// Live plugin 2.0.1 (2026-12-02): each batch left a "[MCPBATCH] wrote ..." ERROR in the Console, so
// unity-validate (0 errors) failed after any batch. The owned editor methods log a plain receipt.
test("the owned batch templates never log their receipt as a console error", () => {
  for (const f of ["McpBatch.cs", "McpAssetBatch.cs"]) {
    const src = readFileSync(new URL(`./templates/Editor/${f}`, import.meta.url), "utf8");
    assert.match(src, /Debug\.Log\("\[MCP(ASSET)?BATCH\] wrote "/, f);
    assert.doesNotMatch(src, /Debug\.LogError\("\[MCP(ASSET)?BATCH\]/, f);
  }
});
