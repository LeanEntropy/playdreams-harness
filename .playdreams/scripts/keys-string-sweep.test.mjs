// @policy-test
// Keys moved off Settings to their own page (Keys plan 5.5): no shipped .mjs / .js / .md still sends
// the owner to the old place. History (CHANGELOG.md, WHATS-NEW.md, the manifest's changelog) and the
// private harness-dev tree (plans, reports) are exempt. The needle is built from parts so this file
// does not match itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "./paths.mjs";

const OLD = ["Settings", "Keys"].join(" > ");
const EXEMPT = /^(harness-dev\/|CHANGELOG\.md$|WHATS-NEW\.md$)/;

test("no shipped file names the old Keys place", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--", "*.mjs", "*.js", "*.md"], {
    cwd: HARNESS_ROOT,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((f) => f && !EXEMPT.test(f));
  assert.ok(files.length > 500, "the scan sees the shipped tree");
  const needle = new RegExp(`${OLD}\\b`);
  const left = [];
  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(HARNESS_ROOT, f), "utf8");
    } catch {
      continue; // a tracked file deleted in the working tree
    }
    if (needle.test(text)) left.push(f);
  }
  assert.deepEqual(left, [], `"${OLD}" is now "the Keys page"`);
});
