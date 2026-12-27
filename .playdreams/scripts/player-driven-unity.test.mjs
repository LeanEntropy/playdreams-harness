import assert from "node:assert/strict";
import { test } from "node:test";
import { auditScriptCs, auditUnityProject, startupScripts } from "./player-driven-unity.mjs";

const DEFECT = `using UnityEngine;\npublic class PerfProbe : MonoBehaviour {\n  void Awake() { InvokeRepeating("Tick", 0f, 0.1f); StartCoroutine("RunAutoplay"); }\n}`;
const GUARDED = `using System; using UnityEngine;\npublic class PerfProbe : MonoBehaviour {\n  void Awake() {\n    var args = Environment.GetCommandLineArgs();\n    if (Array.IndexOf(args, "--pd-probe") < 0) return;\n    InvokeRepeating("Tick", 0f, 0.1f);\n  }\n}`;
const RUNTIME_INIT = `using UnityEngine;\npublic static class Boot {\n  [RuntimeInitializeOnLoadMethod]\n  static void Go() { UnityEngine.Object.Instantiate(Resources.Load("AutoplayDriver")); }\n}`;
const G = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

test("REJECTS an unguarded autoplay coroutine on Awake; ACCEPTS the command-line-guarded one; inert stays inert", () => {
  assert.equal(auditScriptCs(DEFECT).verdict, "unguarded");
  assert.deepEqual(
    auditScriptCs(DEFECT)
      .unguarded.map((u) => u.activation)
      .sort(),
    ["driver-coroutine", "invoke-repeating"],
  );
  assert.equal(auditScriptCs(GUARDED).verdict, "guarded");
  assert.equal(
    auditScriptCs("public class X : MonoBehaviour { void Update() {} }").verdict,
    "inert",
  );
  assert.equal(
    auditScriptCs(RUNTIME_INIT).verdict,
    "unguarded",
    "a RuntimeInitializeOnLoadMethod is an entry point",
  );
});

test("startupScripts: scene- AND prefab-referenced MonoBehaviours, plus any RuntimeInitializeOnLoadMethod; binary YAML is unsupported", () => {
  const files = {
    "Assets/Scenes/Main.unity": `%YAML 1.1\n--- !u!114 &1\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G}, type: 3}\n`,
    "Assets/Prefabs/Car.prefab": `%YAML 1.1\n--- !u!114 &2\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, type: 3}\n`,
    "Assets/Scripts/PerfProbe.cs.meta": `guid: ${G}\n`,
    "Assets/Scripts/PerfProbe.cs": DEFECT,
    "Assets/Scripts/CarBrain.cs.meta": "guid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
    "Assets/Scripts/CarBrain.cs": "public class CarBrain : MonoBehaviour {}",
    "Assets/Scripts/Boot.cs.meta": "guid: cccccccccccccccccccccccccccccccc\n",
    "Assets/Scripts/Boot.cs": RUNTIME_INIT,
    "Assets/Scripts/Unused.cs.meta": "guid: dddddddddddddddddddddddddddddddd\n",
    "Assets/Scripts/Unused.cs": DEFECT,
  };
  const io = {
    read: (p) => {
      const k = p.replaceAll("\\", "/").replace(/^\/p\//, "");
      if (!(k in files)) throw new Error("ENOENT");
      return files[k];
    },
    list: () => Object.keys(files).map((k) => `/p/${k}`),
  };
  const s = startupScripts({ projectRoot: "/p", ...io });
  assert.deepEqual(s.targets.map((t) => t.file).sort(), [
    "Assets/Scripts/Boot.cs",
    "Assets/Scripts/CarBrain.cs",
    "Assets/Scripts/PerfProbe.cs",
  ]);
  assert.equal(s.unsupported.length, 0);
  const r = auditUnityProject({ projectRoot: "/p", ...io });
  assert.equal(r.ok, false);
  assert.match(r.reason, /PerfProbe/);
  assert.match(r.reason, /Boot/);
  const bin = { ...files, "Assets/Scenes/Bin.unity": " binary" };
  const r2 = auditUnityProject({
    projectRoot: "/p",
    read: (p) => bin[p.replaceAll("\\", "/").replace(/^\/p\//, "")],
    list: () => Object.keys(bin).map((k) => `/p/${k}`),
  });
  assert.equal(r2.ok, false);
  assert.equal(
    r2.unsupported.length,
    1,
    "a binary-serialised scene cannot be audited and is never a pass",
  );
});
