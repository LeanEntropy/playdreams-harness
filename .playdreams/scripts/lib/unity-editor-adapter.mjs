// unity-editor-adapter — the live-editor half of the Unity joint transaction (lib/tool-apply-unity.mjs),
// behind one small interface so the transaction is testable with fixtures:
//   isOpen(gameDir)        an editor has THIS project open (Library/EditorInstance.json with a live
//                          pid, or a Unity process whose -projectPath is this project)
//   sameProject(gameDir)   the open editor reports this project path
//   waitForReady(gameDir)  `unity-mcp-cli wait-for-ready` through the resolver (mcp-wrap client)
//   resolve(gameDir)       ask Package Manager to re-read manifest.json now (Client.Resolve through
//                          the exec tool the plugin lists); an unfocused editor never does it alone
//   gate()                the mcp-wrap capability gate, re-run (its cache invalidated first)
//   validate(gameDir)      unity-validate after the switch: clear + force a recompile, refresh
//                          (through the tool the plugin lists — mcp-wrap tool-names.mjs), AWAIT
//                          ready, then 0 errors from Unity's own Console (mcp-wrap console.mjs)
// Each call is proven on a real editor (plugin 1.7.1, 2026-11-08); the transaction as a whole is
// NOT. Anything unreadable is a failure → rollback.
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { timeLimits } from "./time-limits.mjs";

export const FRESH_COMPILE = [
  'System.Type.GetType("UnityEditor.LogEntries, UnityEditor").GetMethod("Clear", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static).Invoke(null, null);',
  "UnityEditor.Compilation.CompilationPipeline.RequestScriptCompilation();",
  "return 1;",
].join("\n");

// deps.load(file) replaces the mcp-wrap module import (tests).
export function defaultEditor(root, deps = {}) {
  const wrap = (_root, f) =>
    deps.load
      ? deps.load(f)
      : import(pathToFileURL(nodePath.join(root, ".playdreams/engines/unity/mcp-wrap", f)).href);
  const lock = () => import("../unity-project-lock.mjs");
  return {
    async isOpen(gameDir) {
      return (await lock()).detectProjectLock(gameDir).blocked === true;
    },
    async sameProject(gameDir) {
      const l = await lock();
      const r = l.detectProjectLock(gameDir);
      // EditorInstance.json lives in THIS project's Library; a process hit already matched the path.
      return r.blocked === true;
    },
    async waitForReady(gameDir) {
      const c = await wrap(root, "client.mjs");
      return c.waitForReady({ unityProjectPath: gameDir, timeoutMs: timeLimits(root).startMs });
    },
    async resolve(gameDir) {
      const c = await wrap(root, "client.mjs");
      const tn = await wrap(root, "tool-names.mjs");
      const opts = { unityProjectPath: gameDir };
      try {
        tn.resetDiscovery?.();
        const req = tn.request("exec", await tn.discoverTools(opts, { callTool: c.call }), {
          csharpCode: "UnityEditor.PackageManager.Client.Resolve(); return 1;",
        });
        const r = await c.call(req.tool, req.args, opts);
        return r?.kind === "success"
          ? { ok: true }
          : { ok: false, reason: `${req.tool}: ${r?.reason ?? "failed"}` };
      } catch (e) {
        return { ok: false, reason: e?.message ?? String(e) };
      } finally {
        c.closeAgents?.();
      }
    },
    async gate() {
      const g = await wrap(root, "gate.mjs");
      g.resetGate();
      const v = await g.capabilityGate();
      const ok = v.directOk === true && v.contractOk === true;
      return { ok, reason: ok ? null : (v.reason ?? "gate not healthy") };
    },
    async validate(gameDir) {
      const c = await wrap(root, "client.mjs");
      const tn = await wrap(root, "tool-names.mjs");
      const { consoleCounts } = await wrap(root, "console.mjs");
      const opts = { unityProjectPath: gameDir };
      try {
        // An unlisted tool logs a console ERROR, so refresh only through one the plugin lists; the
        // plugin may have just changed version, so the listing is read afresh.
        tn.resetDiscovery?.();
        const listed = await tn.discoverTools(opts, { callTool: c.call });
        const refresh = tn.request("refresh", listed);
        // Clear, then force a full recompile + reload: the switch itself logs errors that are not
        // the new state (live 1.7.1 → 2.0.1: the old server still held the port, "MCP server
        // process exited early", then the plugin restarted it). A fresh compile and reload
        // re-log every real compile and load error; Unity's Clear keeps compile errors anyway.
        const fresh = tn.request("exec", listed, { csharpCode: FRESH_COMPILE });
        const f = await c.call(fresh.tool, fresh.args, opts);
        if (f?.kind !== "success")
          return { ok: false, reason: `${fresh.tool}: ${f?.reason ?? "recompile request failed"}` };
        await c.call(refresh.tool, refresh.args, opts);
        const ready = await c.waitForReady({
          unityProjectPath: gameDir,
          timeoutMs: timeLimits(root).startMs,
        });
        if (ready?.ok !== true)
          return {
            ok: false,
            reason: `editor not ready after refresh: ${ready?.out ?? "no answer"}`,
          };
        // Unity's own Console counts (console.mjs); the 1.x RQL console source misses load errors.
        const r = await consoleCounts(c.call, opts, { discover: async () => listed });
        if (r.ok) return { ok: true };
        return { ok: false, reason: r.reason ?? `${r.errors} console error(s): ${r.messages[0]}` };
      } catch (e) {
        return { ok: false, reason: e?.message ?? String(e) };
      } finally {
        c.closeAgents?.();
      }
    },
  };
}
