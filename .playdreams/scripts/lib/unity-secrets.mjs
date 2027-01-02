// unity-secrets — the check for passwords and keys around one Unity build (lib/build-secrets.mjs). Before
// it: the game's code, and every file in a StreamingAssets or Resources folder, which Unity always packs.
// Other assets go in only when something uses them, so they are looked at in the finished app.
import { existsSync } from "node:fs";
import path from "node:path";
import { sha256File } from "../release-verify-core.mjs";
import { appendMerged } from "../release-verify-writer.mjs";
import { secretCheck } from "./build-secrets.mjs";
import { APP_FILES } from "./godot-secrets.mjs";
import { knownSecrets, scanArchive, scanSource, scanTree, tidy } from "./secret-scan.mjs";
import { isPrivateOutput } from "./unity-build-check.mjs";

// Folders Unity leaves out of a player: hidden ones, "Name~", the editor's own code and tests.
const NOT_PACKED = /(?:^|\/)(?:\.[^/]*|[^/]*~|Editor|Tests?|Editor Default Resources|Gizmos)\/$/i;
const PACKED = /(?:^|\/)(?:StreamingAssets|Resources)\//;

export const notPacked = (rel) => {
  if (rel.endsWith("/")) return NOT_PACKED.test(rel);
  return rel.endsWith(".meta") || !(rel.endsWith(".cs") || PACKED.test(rel));
};

/**
 * → { before(), after(target, files), record(file), done() }. before() and after() give the message that
 * stops the build, or null. `warn` gets everything that does not.
 */
export function unitySecrets({ root, project, platform, warn }) {
  const known = knownSecrets(root, { appFiles: APP_FILES.map((f) => path.join(project, f)) });
  const check = secretCheck({ root, platform, warn });
  let inside = [];
  return {
    before() {
      const assets = path.join(project, "Assets");
      if (!existsSync(assets)) return null;
      const found = scanSource(assets, known, notPacked);
      return check.before(tidy(found.map((f) => ({ ...f, file: `Assets/${f.file}` }))));
    },
    after(target, files = [target]) {
      let found;
      try {
        found = /\.(?:aab|apk)$/i.test(target)
          ? scanArchive(target, known)
          : scanTree(target, known, {
              skip: (rel) => rel.endsWith("/") && isPrivateOutput(rel.slice(0, -1)),
            });
      } catch (e) {
        warn(`${path.basename(target)} was not searched for passwords and keys: ${e.message}`);
        return null;
      }
      const all = tidy(found);
      inside = all.filter((f) => f.sure).map(({ file, name }) => ({ file, name }));
      return check.after(all, files);
    },
    /** For the upload, which asks again. */
    record: (file) => appendMerged(sha256File(file), { secretsInApp: inside }, { root }),
    done: check.done,
  };
}
