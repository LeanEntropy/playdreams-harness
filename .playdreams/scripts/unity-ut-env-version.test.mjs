// The vendored Unity toolkit (ut_env.find_editor / preflight) derives the editor version: UNITY_EDITOR,
// else the given or project's ProjectVersion.txt version, else the one Unity Hub install. Several installs
// or none -> it raises and lists them so the agent asks; it never picks a pinned or newest version.
// ut_env imports fcntl (POSIX only), so the probe stubs it; the Hub folder is a temp fake.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPTS = join(
  REPO,
  ".playdreams/engines/unity/agent-extensions/unity-skills/scenario-unity-expert/scripts",
);

const PROBE = `
import json, os, sys, types
sys.modules["fcntl"] = types.ModuleType("fcntl")
sys.path.insert(0, sys.argv[1])
import ut_env
ut_env.HUB_EDITORS = sys.argv[2]
ut_env.project_lock = lambda p: None
os.environ.pop("UNITY_EDITOR", None)
def run(fn):
    try:
        return {"version": fn()}
    except FileNotFoundError as e:
        return {"error": str(e)}
case = sys.argv[3]
if case == "plain":
    out = run(lambda: ut_env.find_editor()["version"])
elif case == "explicit":
    out = run(lambda: ut_env.find_editor("6000.1.0f1")["version"])
elif case == "preflight":
    pf = ut_env.preflight(sys.argv[4])
    out = {"version": (pf["editor"] or {}).get("version"), "error": pf.get("editor_error")}
print(json.dumps(out))
`;

function python() {
  for (const bin of ["python3", "python"]) {
    try {
      execFileSync(bin, ["-I", "-c", "import sys; assert sys.version_info >= (3, 9)"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return bin;
    } catch {}
  }
  return null;
}
const PY = python();

function withHub(versions, fn) {
  const tmp = makeTempDir("ut-env-");
  try {
    const hub = join(tmp, "Hub");
    mkdirSync(hub);
    for (const v of versions) {
      const dir = join(hub, v, "Unity.app", "Contents", "MacOS");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "Unity"), "");
    }
    return fn(hub, tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const probe = (hub, args) =>
  JSON.parse(
    execFileSync(PY, ["-I", "-B", "-c", PROBE, SCRIPTS, hub, ...args], {
      encoding: "utf8",
      windowsHide: true,
    }),
  );

const opts = { skip: PY ? false : "no python 3.9+ on PATH" };

test("no version, no UNITY_EDITOR, no Hub install: raises the neutral message", opts, () => {
  withHub([], (hub) => {
    const r = probe(hub, ["plain"]);
    assert.equal(r.version, undefined);
    assert.match(
      r.error,
      /^no Unity version given: pass the project's ProjectSettings\/ProjectVersion\.txt version, set UNITY_EDITOR, or install the latest Unity 6 release with Unity Hub; installed: \[\]$/,
    );
  });
});

test("no version, several Hub installs: raises and lists them (the agent asks)", opts, () => {
  withHub(["6000.3.1f1", "6000.0.5f1"], (hub) => {
    const r = probe(hub, ["plain"]);
    assert.equal(r.version, undefined);
    assert.match(
      r.error,
      /^no Unity version given: .*installed: \['6000\.0\.5f1', '6000\.3\.1f1'\]$/,
    );
  });
});

test("no version, exactly one Hub install: that editor is used", opts, () => {
  withHub(["6000.2.7f1"], (hub) => {
    assert.deepEqual(probe(hub, ["plain"]), { version: "6000.2.7f1" });
  });
});

test("an explicit version picks that Hub editor", opts, () => {
  withHub(["6000.1.0f1", "6000.3.1f1"], (hub) => {
    assert.deepEqual(probe(hub, ["explicit"]), { version: "6000.1.0f1" });
  });
});

test("preflight(project) uses the project's ProjectVersion.txt version", opts, () => {
  withHub(["6000.1.0f1", "6000.2.0f1"], (hub, tmp) => {
    const proj = join(tmp, "Proj");
    mkdirSync(join(proj, "Assets"), { recursive: true });
    mkdirSync(join(proj, "ProjectSettings"));
    writeFileSync(
      join(proj, "ProjectSettings", "ProjectVersion.txt"),
      "m_EditorVersion: 6000.2.0f1\n",
    );
    assert.deepEqual(probe(hub, ["preflight", proj]), { version: "6000.2.0f1", error: null });
  });
});
