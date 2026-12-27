import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, install } from "../install-into.mjs";
import { makeTempDir } from "./test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const F = ".playdreams/scripts/a.mjs";
const lines = (over = {}) =>
  `${Array.from({ length: 12 }, (_, i) => over[i] ?? `// line ${i}`).join("\n")}\n`;
const V1 = lines();
const V2 = lines({ 2: "// two, new in v2" });
const V3 = lines({ 2: "// two, new in v2", 9: "// nine, new in v3" });
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
function release(text, version) {
  const root = makeTempDir("chosen-src-");
  const manifest = { templateVersion: version, managed: { files: [F], directories: [] } };
  put(root, ".playdreams/template-manifest.json", JSON.stringify(manifest));
  put(root, ".playdreams/seed-hashes.json", "{}");
  put(
    root,
    ".playdreams/stock-hashes.json",
    JSON.stringify({ [F]: [V1, V2, V3].map(hashContent) }),
  );
  put(root, F, text);
  return root;
}

test("a project that went back to an old release's lines itself keeps that choice", () => {
  const proj = makeTempDir("chosen-");
  install({ sourceRoot: release(V2, "2.0.0"), targetRoot: proj });
  // The project's own history holds what the last update installed: the merge base.
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  for (const a of [
    ["init", "-q"],
    ["add", "-A"],
    [...id, "commit", "-qm", "harness 2.0.0"],
  ])
    execFileSync("git", a, { cwd: proj, windowsHide: true });
  put(proj, F, V1); // the project undoes the v2 change, by hand
  install({ sourceRoot: release(V3, "3.0.0"), targetRoot: proj });
  const got = readFileSync(join(proj, F), "utf8");
  assert.match(got, /\/\/ line 2\n/, "the project's own choice");
  assert.match(got, /nine, new in v3/, "and the new release's change");
});

test("an untouched file still moves to the new release", () => {
  const proj = makeTempDir("chosen-");
  install({ sourceRoot: release(V1, "1.0.0"), targetRoot: proj });
  install({ sourceRoot: release(V3, "3.0.0"), targetRoot: proj });
  assert.equal(readFileSync(join(proj, F), "utf8"), V3);
});
