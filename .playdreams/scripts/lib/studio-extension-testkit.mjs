// Shared by the studio-extension tests: a project of one engine, with only what they read.
import { cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { put, STUDIO } from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const HARNESS = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const REGISTRY = JSON.stringify({
  active: "fox-run",
  prototypes: { "fox-run": { status: "active" } },
});

export function project(engine) {
  const root = makeTempDir("studio-ext-");
  cpSync(join(HARNESS, STUDIO, "schemas"), join(root, STUDIO, "schemas"), { recursive: true });
  const unity = engine === "unity";
  put(
    root,
    ".playdreams/config.json",
    JSON.stringify({
      engine,
      gameDirMode: "prototypes-workspace",
      ...(unity && { unityProjectDir: "Game" }),
    }),
  );
  if (unity) {
    put(root, "Game/ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.3.1f1\n");
    put(root, "Game/Assets/a.txt", "");
    put(root, "Game/Packages/com.playdreams.characters/package.json", "{}\n");
  } else {
    put(root, "prototypes/registry.json", REGISTRY);
    put(root, "prototypes/fox-run/package.json", "{}\n");
  }
  return root;
}
