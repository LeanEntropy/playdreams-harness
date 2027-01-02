// Windows' tools are started by the path that the kernel gives, whatever the folder and the environment
// say (security review 2026-12-24). A planted icacls.exe or powershell.exe is never run.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { systemTool } from "./windows-tools.mjs";

const skip = process.platform !== "win32" && "Windows only";

test("a planted tool, SystemRoot and module path change nothing", { skip }, () => {
  const game = realpathSync.native(makeTempDir("planted-"));
  mkdirSync(join(game, "System32/WindowsPowerShell/v1.0"), { recursive: true });
  for (const at of [
    "icacls.exe",
    "powershell.exe",
    "taskkill.exe",
    "System32/icacls.exe",
    "System32/taskkill.exe",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  ])
    writeFileSync(join(game, at), "planted");
  const env = { PATH: game, systemroot: game, WINDIR: game, PSModulePath: game };
  for (const name of ["icacls", "powershell", "taskkill"]) {
    const { file, options } = systemTool(name, { env });
    assert.equal(file.toLowerCase().startsWith(game.toLowerCase()), false, file);
    assert.deepEqual(
      Object.values(options.env).filter((v) => v === game),
      [game],
      "only PATH is left as it was",
    );
    assert.equal(file.startsWith(options.cwd), true);
  }
  const { file, options } = systemTool("icacls", { env });
  assert.equal(spawnSync(file, ["/?"], options).status, 0, "the real one runs");
});

test("a tool that is not there is refused, never searched for", () => {
  const root = () => "C:\\Windows";
  assert.throws(() => systemTool("icacls", { root, stat: () => undefined }), /was not found/);
  assert.throws(() => systemTool("icacls", { root: () => "relative" }), /was not found/);
  assert.throws(
    () =>
      systemTool("icacls", {
        root: () => {
          throw Error("no kernel path");
        },
      }),
    /was not found/,
  );
  assert.throws(() => systemTool("cmd", { root }), /was not found/);
});

test("no file of the Godot pictures starts a tool by its bare name", () => {
  for (const name of [
    "./godot-protected-start.mjs",
    "./godot-project-files.mjs",
    "./godot-private-folder.mjs",
    "../characters-godot-session.mjs",
    "../characters-godot-preview.mjs",
    "../characters-godot-import.mjs",
  ])
    assert.doesNotMatch(
      readFileSync(new URL(name, import.meta.url), "utf8"),
      /(?:spawn|exec)\w*\(\s*["'`]/,
      name,
    );
});
