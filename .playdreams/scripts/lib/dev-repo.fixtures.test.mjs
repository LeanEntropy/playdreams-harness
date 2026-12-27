// Test fixture (no tests here): make a temp root pass inHarnessDevRepo, for the owner-side verbs, and
// skip in a clone of the public repo what reads private reference files.
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEV_GUIDE, inContributorClone } from "./dev-repo.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** For a test that reads private files: true after a skip. Only a public clone skips; elsewhere a missing file fails. */
export function skipInPublicClone(t, root = REPO) {
  const skip = inContributorClone(root);
  if (skip) t.skip("reads reference files that are not in the public repo");
  return skip;
}

/** A clone of the public repo as released: the README's quick start and a contributor both begin here. */
export function markAsPublicClone(root, { url = PUBLIC_URL } = {}) {
  const files = {
    "package.json": JSON.stringify({ name: "playdreams-harness" }),
    ".playdreams/personas/.keep": "",
    ".playdreams/config.json": '{"engine":"godot","gameDir":".","gameDirMode":"repo-root"}',
    "project.godot": '[application]\nconfig/name="New Game"\nrun/main_scene=""\n',
    "docs/setup.md": "",
    ".git/config": `[remote "origin"]\n\turl = ${url}\n`,
  };
  for (const [rel, text] of Object.entries(files)) {
    nodeFs.mkdirSync(dirname(join(root, rel)), { recursive: true });
    nodeFs.writeFileSync(join(root, rel), text);
  }
}
const PUBLIC_URL = "https://github.com/LeanEntropy/playdreams-harness.git";

export function markAsDevRepo(root, fsLike = nodeFs) {
  const put = (rel, text) => {
    fsLike.mkdirSync(dirname(join(root, rel)), { recursive: true });
    fsLike.writeFileSync(join(root, rel), text);
  };
  put("package.json", JSON.stringify({ name: "playdreams-harness" }));
  put(".playdreams/personas/.keep", "");
  put(DEV_GUIDE, "# dev\n");
  put(
    ".git/config",
    '[remote "origin"]\n\turl = https://github.com/playdreams-org/playdreams-harness-dev.git\n',
  );
}
