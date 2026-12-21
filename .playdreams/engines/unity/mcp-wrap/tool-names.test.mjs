// The capability seam: every selector picks the tool the installed plugin lists, or refuses
// (UnityCapabilityError) before anything is dispatched.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  CAPABILITIES,
  discoverTools,
  parsePlayState,
  parseToolList,
  pick,
  REMOVED_IN_1_0,
  request,
  resetDiscovery,
  UnityCapabilityError,
} from "./tool-names.mjs";

// What each plugin generation lists. Pre-1.0: the per-action tools; modern (1.x/2.x): RQL.
const PRE_1_0 = new Set([
  "script-execute",
  "assets-refresh",
  "editor-application-get-state",
  "editor-application-set-state",
  "unity-tool-list",
]);
const MODERN = new Set(["csharp-exec", "script-execute", "rql-query", "rql-mutate", "unity-tool-list"]);
const LISTINGS = { pre: PRE_1_0, modern: MODERN, empty: new Set(), failed: null };

const EXPECT = {
  exec: { pre: "script-execute", modern: "csharp-exec" },
  refresh: { pre: "assets-refresh", modern: "rql-mutate" },
  playStateGet: { pre: "editor-application-get-state", modern: "rql-query" },
  playStateSet: { pre: "editor-application-set-state", modern: "rql-mutate" },
  verifySample: { pre: "editor-application-get-state", modern: "rql-query" },
};

beforeEach(() => resetDiscovery());

for (const [cap, want] of Object.entries(EXPECT)) {
  test(`${cap}: picks the listed tool on each plugin generation, refuses on empty/failed listings`, () => {
    const { candidates } = CAPABILITIES[cap];
    assert.equal(pick(LISTINGS.pre, candidates), want.pre);
    assert.equal(pick(LISTINGS.modern, candidates), want.modern);
    for (const bad of ["empty", "failed"]) {
      assert.throws(
        () => pick(LISTINGS[bad], candidates),
        (e) =>
          e instanceof UnityCapabilityError &&
          candidates.every((c) => e.message.includes(c)) &&
          /cli\.mjs version/.test(e.message) &&
          /plugin version/i.test(e.message),
      );
    }
  });
}

test("pick refuses when the listing has none of the candidates", () => {
  assert.throws(() => pick(new Set(["ping"]), ["csharp-exec"]), UnityCapabilityError);
});

test("request builds the per-tool arguments", () => {
  assert.deepEqual(request("refresh", PRE_1_0), { tool: "assets-refresh", args: {} });
  assert.deepEqual(request("refresh", MODERN), {
    tool: "rql-mutate",
    args: { query: "editor | call RefreshAssets()" },
  });
  assert.deepEqual(request("playStateSet", MODERN, { playing: true }).args, {
    query: "editor | set isPlaying = true",
  });
  assert.deepEqual(request("playStateSet", PRE_1_0, { playing: false }).args, {
    isPlaying: false,
    isPaused: false,
  });
  assert.deepEqual(request("exec", MODERN, { csharpCode: "1", isMethodBody: true }), {
    tool: "csharp-exec",
    args: { csharpCode: "1", isMethodBody: true },
  });
  assert.deepEqual(request("playStateGet", MODERN).args, {
    query: "editor | select isPlaying isPaused isCompiling",
  });
});

test("discoverTools: the relay listing first, unity-tool-list when unreadable, null when both fail", async () => {
  let calls = 0;
  const viaRelay = await discoverTools(
    {},
    {
      listTools: async () => MODERN,
      callTool: async () => {
        calls++;
      },
    },
  );
  assert.equal(viaRelay, MODERN);
  assert.equal(calls, 0, "unity-tool-list not called when the relay lists tools");

  resetDiscovery();
  const seen = [];
  const viaTool = await discoverTools(
    {},
    {
      listTools: async () => null,
      callTool: async (tool) => {
        seen.push(tool);
        return { kind: "success", data: { tools: [{ name: "script-execute" }, { name: "assets-refresh" }] } };
      },
    },
  );
  assert.deepEqual(seen, ["unity-tool-list"]);
  assert.deepEqual([...viaTool].sort(), ["assets-refresh", "script-execute"]);

  resetDiscovery();
  const none = await discoverTools(
    {},
    { listTools: async () => null, callTool: async () => ({ kind: "failure", reason: "timeout" }) },
  );
  assert.equal(none, null);
});

test("discoverTools reads once per process", async () => {
  let n = 0;
  const deps = { listTools: async () => (n++, MODERN), callTool: async () => null };
  await discoverTools({}, deps);
  await discoverTools({}, deps);
  assert.equal(n, 1);
});

test("parseToolList reads structured, JSON-in-text and plain-text listings", () => {
  assert.deepEqual([...parseToolList(["a-b", { Name: "c-d" }])], ["a-b", "c-d"]);
  const env = { content: [{ type: "text", text: JSON.stringify([{ id: "rql-query" }]) }] };
  assert.deepEqual([...parseToolList(env)], ["rql-query"]);
  const text = { content: [{ type: "text", text: "- rql-query (shown)\n- csharp-exec (shown)" }] };
  assert.deepEqual([...parseToolList(text)], ["rql-query", "csharp-exec"]);
  assert.equal(parseToolList(null), null);
  assert.equal(parseToolList({ content: [] }), null);
});

test("parsePlayState reads the pre-1.0 result and an RQL row; unreadable is null", () => {
  assert.deepEqual(
    parsePlayState({ structured: { result: { IsPlaying: true, IsPaused: false, IsCompiling: false } } }),
    { isPlaying: true, isPaused: false, isCompiling: false },
  );
  assert.deepEqual(
    parsePlayState({ content: [{ type: "text", text: "isPlaying: false, isPaused: false, isCompiling: true" }] }),
    { isPlaying: false, isPaused: false, isCompiling: true },
  );
  assert.equal(parsePlayState({ content: [{ type: "text", text: "nothing" }] }), null);
});

test("parsePlayState reads the RQL table a 2.x plugin returns (header row, then values)", () => {
  // Live plugin 2.0.1 answer to `editor | select isPlaying isPaused isCompiling` (2026-12-02).
  const live = {
    status: "success",
    content: [{ type: "text", text: "1 result\nisPlaying|isPaused|isCompiling\nfalse|false|false", data: null }],
  };
  assert.deepEqual(parsePlayState(live), { isPlaying: false, isPaused: false, isCompiling: false });
  assert.deepEqual(parsePlayState("1 result\nisCompiling | isPlaying\ntrue | true"), {
    isPlaying: true,
    isPaused: undefined,
    isCompiling: true,
  });
  assert.equal(parsePlayState({ content: [{ type: "text", text: "isPlaying|isPaused\nyes|no" }] }), null);
});

test("REMOVED_IN_1_0 holds the upstream table plus the reflection tools", () => {
  for (const id of ["assets-refresh", "editor-application-get-state", "scene-list-opened"])
    assert.ok(REMOVED_IN_1_0.includes(id), id);
  assert.ok(REMOVED_IN_1_0.includes("reflection-method-find"));
  assert.ok(REMOVED_IN_1_0.includes("reflection-method-call"));
  assert.equal(new Set(REMOVED_IN_1_0).size, REMOVED_IN_1_0.length);
});
