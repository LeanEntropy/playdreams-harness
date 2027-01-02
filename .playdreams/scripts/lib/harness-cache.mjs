// The harness update clone: ONE machine-wide cache of harness code (owner decision 2026-11-15), the
// only home-dir location an update, engine switch or sidecar merge uses. It holds harness source,
// never project data; every project that updates shares it. Allowlisted in
// no-out-of-project-storage.test.mjs — keep every home-dir read for it in this file.
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The user's home dir ("" when the OS reports none). */
export function userHome() {
  return homedir();
}

/** <home>/.playdreams/harness-cache-codex (falls back to the OS temp dir on a box with no home). */
export function harnessCacheDir(home = userHome()) {
  return join(home || tmpdir(), ".playdreams", "harness-cache-codex");
}
