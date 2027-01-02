// validate(): refresh through the tool the plugin lists, AWAIT the editor's ready state, only then
// read Unity's console. A wait that rejects or reports not-ready, or a plugin offering no refresh
// tool, fails validate — never a pass.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { defaultEditor, FRESH_COMPILE } from "./unity-editor-adapter.mjs";

// A non-Unity project never receives the Unity tree (engine-files rule): these tests skip there.
const NEEDS_UNITY = {
  skip: existsSync(new URL("../../engines/unity/mcp-wrap/tool-names.mjs", import.meta.url))
    ? false
    : "the Unity tree is withheld here",
};

async function fakes({ listed = new Set(["csharp-exec", "rql-mutate"]), wait, errors = 0 } = {}) {
  const tn = await import("../../engines/unity/mcp-wrap/tool-names.mjs");
  const log = [];
  const modules = {
    "tool-names.mjs": { ...tn, discoverTools: async () => listed },
    "client.mjs": {
      call: async (tool, args) => {
        log.push(`call:${tool}`);
        return { kind: "success", data: args };
      },
      waitForReady: (...a) => {
        log.push("wait:start");
        return wait(...a).then((r) => {
          log.push("wait:done");
          return r;
        });
      },
      closeAgents: () => {},
    },
    "console.mjs": {
      consoleCounts: async (_call, _opts, deps) => {
        log.push(`console:${[...(await deps.discover())].join(",")}`);
        return errors ? { ok: false, errors, messages: ["boom"] } : { ok: true };
      },
    },
  };
  return { modules, log, editor: defaultEditor("/root", { load: async (f) => modules[f] }) };
}

const later = (v) => new Promise((res) => setTimeout(() => res(v), 5));

test(
  "validate refreshes via the listed tool, awaits ready, then reads the console",
  NEEDS_UNITY,
  async () => {
    const { log, editor } = await fakes({ wait: () => later({ ok: true, out: "ready" }) });
    assert.deepEqual(await editor.validate("/game"), { ok: true });
    assert.deepEqual(log, [
      "call:csharp-exec",
      "call:rql-mutate",
      "wait:start",
      "wait:done",
      "console:csharp-exec,rql-mutate",
    ]);
  },
);

test("validate on a pre-1.0 listing refreshes with the pre-1.0 tool", NEEDS_UNITY, async () => {
  const listed = new Set(["script-execute", "assets-refresh"]);
  const { log, editor } = await fakes({ listed, wait: () => later({ ok: true }) });
  assert.equal((await editor.validate("/game")).ok, true);
  assert.deepEqual(log.slice(0, 2), ["call:script-execute", "call:assets-refresh"]);
});

// Live 1.7.1 → 2.0.1 switch (2026-12-02): the old server still held the port, so the new plugin
// logged "MCP server process exited early" and restarted it; validate counted that and rolled back.
test(
  "validate clears and forces a recompile before refreshing, so only re-logged errors count",
  NEEDS_UNITY,
  async () => {
    const { modules, log, editor } = await fakes({ wait: () => later({ ok: true }) });
    const sent = [];
    const call = modules["client.mjs"].call;
    modules["client.mjs"].call = async (tool, args) => {
      sent.push(args);
      return call(tool, args);
    };
    assert.equal((await editor.validate("/game")).ok, true);
    assert.equal(sent[0].csharpCode, FRESH_COMPILE);
    assert.match(FRESH_COMPILE, /LogEntries[\s\S]*"Clear"[\s\S]*RequestScriptCompilation/);
    assert.equal(log[0], "call:csharp-exec");
  },
);

test(
  "a rejected or not-ready wait fails validate before the console is read",
  NEEDS_UNITY,
  async () => {
    for (const wait of [
      () => Promise.reject(new Error("editor gone")),
      () => later({ ok: false, out: "timeout" }),
    ]) {
      const { log, editor } = await fakes({ wait });
      const r = await editor.validate("/game");
      assert.equal(r.ok, false);
      assert.match(r.reason, /editor gone|not ready/);
      assert.ok(!log.some((l) => l.startsWith("console:")), "console never read");
    }
  },
);

test(
  "a plugin with no refresh tool fails validate with the capability message, nothing sent",
  NEEDS_UNITY,
  async () => {
    const { log, editor } = await fakes({ listed: null, wait: () => later({ ok: true }) });
    const r = await editor.validate("/game");
    assert.equal(r.ok, false);
    assert.match(r.reason, /assets-refresh, rql-mutate/);
    assert.match(r.reason, /cli\.mjs version/);
    assert.deepEqual(log, []);
  },
);

test("console errors fail validate with the first message", NEEDS_UNITY, async () => {
  const { editor } = await fakes({ wait: () => later({ ok: true }), errors: 2 });
  const r = await editor.validate("/game");
  assert.equal(r.ok, false);
  assert.match(r.reason, /2 console error\(s\): boom/);
});

test(
  "resolve asks Package Manager through the listed exec tool; no exec tool is a failure",
  NEEDS_UNITY,
  async () => {
    const { log, editor } = await fakes({ wait: () => later({ ok: true }) });
    assert.deepEqual(await editor.resolve("/game"), { ok: true });
    assert.deepEqual(log, ["call:csharp-exec"]);
    const none = await fakes({ listed: new Set(["rql-query"]), wait: () => later({ ok: true }) });
    const r = await none.editor.resolve("/game");
    assert.equal(r.ok, false);
    assert.match(r.reason, /csharp-exec, script-execute/);
    assert.deepEqual(none.log, []);
  },
);
