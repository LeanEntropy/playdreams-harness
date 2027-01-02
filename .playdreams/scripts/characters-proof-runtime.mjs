// characters-proof-runtime — the engine runtime of an earlier release, for the engine proofs: a game
// that was not updated must still import what the studio publishes now. The files come from the
// release's git tag and must have the digest recorded here, so a moved tag is no evidence.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { absent, unverifiable, verdict } from "./verdict.mjs";

const ENGINES = ".playdreams/studio-plugins/characters/engines";
const SOURCES = {
  godot: `${ENGINES}/godot/addons/playdreams_characters`,
  unity: `${ENGINES}/unity/com.playdreams.characters`,
};
// Per release and engine: sha256 over the sorted "<path> <sha256 of its bytes>\n" lines.
export const RECORDED = Object.freeze({
  "v1.211.0": {
    godot: "68c1926f828397de2ad9734ef1c295283502fa02bc8d81c5a481be9e1d42320f",
    unity: "f7b34c672122469b9befd8bbec5ee20fe2427d64ef43d503c0c3f52f68cdd048",
  },
});

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const treeDigest = (files) =>
  sha(
    [...files]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, bytes]) => `${path} ${sha(bytes)}\n`)
      .join(""),
  );

/** The tagged files as committed → Map(relative path → bytes), or null without the tag. */
function tagged(tag, engine, cwd) {
  const git = (args, input) =>
    spawnSync("git", args, { cwd, input, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const list = git(["ls-tree", "-r", "--full-tree", "--name-only", tag, "--", SOURCES[engine]]);
  if (list.status !== 0) return null;
  const paths = String(list.stdout).split("\n").filter(Boolean);
  if (!paths.length) return null;
  // `cat-file` gives the committed bytes; `git archive` would apply this checkout's line endings.
  const out = git(["cat-file", "--batch"], `${paths.map((p) => `${tag}:${p}`).join("\n")}\n`);
  const files = new Map();
  let at = 0;
  for (const path of paths) {
    const end = out.stdout.indexOf(10, at);
    const size = Number(out.stdout.toString("latin1", at, end).split(" ")[2]);
    files.set(path.slice(SOURCES[engine].length + 1), out.stdout.subarray(end + 1, end + 1 + size));
    at = end + size + 2;
  }
  return files;
}

/** Read and check one release's runtime → { files } or { verdict } when it cannot be used. */
export function releasedRuntime(tag, engine, { cwd, recorded = RECORDED } = {}) {
  const want = recorded[tag]?.[engine];
  if (!want) return { verdict: absent(`no recorded digest for the ${engine} runtime of ${tag}`) };
  const files = tagged(tag, engine, cwd ?? fileURLToPath(new URL(".", import.meta.url)));
  if (!files) return { verdict: unverifiable(`no tag ${tag} in this checkout`) };
  const have = treeDigest(files);
  if (have !== want)
    return {
      verdict: verdict({
        status: "fail",
        reason: `the ${engine} runtime at ${tag} has digest ${have.slice(0, 12)}, recorded ${want.slice(0, 12)}`,
      }),
    };
  return { files };
}

/** Put a runtime where the current one was installed, and nothing else with it. */
export function replaceRuntime(target, files) {
  rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    writeFileSync(join(target, path), bytes);
  }
}
