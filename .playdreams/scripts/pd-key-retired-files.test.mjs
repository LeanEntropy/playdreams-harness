// The retired sign-in modules (gh token, SSH signature, GitHub device code, silent-method detection)
// and their tests were deleted when sign-in became website-only (sol S2). An in-place update must
// remove an unmodified old copy and keep (and report) a customized one: each path is in the
// manifest's removeIfPresent with its historical stock hashes. The upgrade case replays the prior
// release's real bytes from git when this checkout has that history (the public export does not).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, install } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

export const RETIRED_SIGNIN_FILES = Object.freeze([
  ".playdreams/scripts/lib/pd-key-gh.mjs",
  ".playdreams/scripts/lib/pd-key-gh.test.mjs",
  ".playdreams/scripts/lib/pd-key-ssh.mjs",
  ".playdreams/scripts/lib/pd-key-ssh.test.mjs",
  ".playdreams/scripts/lib/pd-key-device.mjs",
  ".playdreams/scripts/lib/pd-key-detect.mjs",
  ".playdreams/scripts/lib/pd-key-detect.test.mjs",
  ".playdreams/scripts/pd-key-setup.test.mjs",
  ".playdreams/scripts/pd-key-consent.test.mjs",
  ".playdreams/scripts/playdreams-mcp/pd-signin-consent.test.mjs",
]);
// The last release that shipped them (the parent of the website-only commit).
const PRIOR = "714a02eb^";

const json = (rel) => JSON.parse(readFileSync(join(HARNESS_ROOT, rel), "utf8"));
const manifest = () => json(".playdreams/template-manifest.json");
const stock = () => json(".playdreams/stock-hashes.json");

test("every retired sign-in file is gone, retired, and carries its stock hashes", () => {
  const m = manifest();
  const s = stock();
  for (const rel of RETIRED_SIGNIN_FILES) {
    assert.equal(existsSync(join(HARNESS_ROOT, rel)), false, `${rel} is deleted`);
    assert.ok(m.managed.removeIfPresent.includes(rel), `${rel} is in removeIfPresent`);
    assert.ok(!m.managed.files.includes(rel), `${rel} is no longer shipped`);
    assert.ok(Array.isArray(s[rel]) && s[rel].length > 0, `${rel} has stock hashes`);
  }
});

function priorBytes(rel) {
  try {
    return execFileSync("git", ["show", `${PRIOR}:${rel}`], {
      cwd: HARNESS_ROOT,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

test("an update from the prior shape removes stock copies and keeps a customized one", (t) => {
  const old = RETIRED_SIGNIN_FILES.map((rel) => [rel, priorBytes(rel)]);
  if (old.some(([, b]) => b == null)) return t.skip("no git history for the prior release");
  const s = stock();
  for (const [rel, bytes] of old) {
    assert.ok(s[rel].includes(hashContent(bytes)), `${rel}: the prior release's hash is known`);
  }
  // A source tree carrying only this release's removal list and stock hashes (fast: no copy).
  const src = makeTempDir("retired-src-");
  mkdirSync(join(src, ".playdreams"));
  const removeIfPresent = manifest().managed.removeIfPresent;
  writeFileSync(
    join(src, ".playdreams/template-manifest.json"),
    JSON.stringify({ managed: { files: [], directories: [], removeIfPresent } }),
  );
  writeFileSync(join(src, ".playdreams/stock-hashes.json"), JSON.stringify(s));
  // The project as the prior release left it, with one file the user changed.
  const target = makeTempDir("retired-target-");
  const custom = ".playdreams/scripts/lib/pd-key-gh.mjs";
  for (const [rel, bytes] of old) {
    mkdirSync(dirname(join(target, rel)), { recursive: true });
    writeFileSync(join(target, rel), rel === custom ? `${bytes}\n// my change\n` : bytes);
  }
  const report = install({ sourceRoot: src, targetRoot: target, includeCodeTemplates: false });
  for (const [rel] of old) {
    if (rel === custom) continue;
    assert.equal(existsSync(join(target, rel)), false, `${rel} removed`);
    assert.ok(report.removed.includes(rel), `${rel} reported removed`);
  }
  assert.ok(existsSync(join(target, custom)), "the customized copy is kept");
  assert.ok(report.kept.includes(custom), "and reported");
});
