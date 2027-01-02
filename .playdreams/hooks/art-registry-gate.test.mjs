import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { registryPaths } from "../scripts/art-registry.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { capList, failureNotice } from "./art-registry-gate.mjs";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489",
  "hex",
);

function withRoot(fn, files = {}) {
  const root = makeTempDir("art-session-");
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), body);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const failLine = (code, files) =>
  `${JSON.stringify({ code, files, at: "2026-11-14T00:00:00Z" })}\n`;

test("new art is never named and never scanned: the notice is about failed writes only", () =>
  withRoot(
    (root) => {
      assert.equal(failureNotice({ cwd: root }), "");
      assert.equal(existsSync(registryPaths(root).events), false, "nothing was registered");
    },
    { "art/hero.png": PNG },
  ));

test("a primary failures.jsonl line is reported once", () =>
  withRoot(
    (root) => {
      appendFileSync(registryPaths(root).failures, failLine("LOCK_TIMEOUT", ["art/a.png"]));
      assert.equal(
        failureNotice({ cwd: root }),
        "[art] 1 provenance write(s) failed: LOCK_TIMEOUT (art/a.png).",
      );
      assert.equal(failureNotice({ cwd: root }), "");
    },
    { ".playdreams/var/art/registry/scan-cache.json": "{}" },
  ));

test("registry dir is a file: the fallback journal is reported once, no throw", () =>
  withRoot(
    (root) => {
      assert.match(failureNotice({ cwd: root }), /APPEND_FAILED \(art\/b\.png\)/);
      assert.equal(failureNotice({ cwd: root }), "", "the in-memory cursor holds");
    },
    {
      ".playdreams/var/art/registry": "not a directory",
      ".playdreams/var/art-registry-failures.jsonl": failLine("APPEND_FAILED", ["art/b.png"]),
    },
  ));

test("the listed names are capped: first 5 plus +N more", () => {
  assert.equal(capList(["a", "b", "c", "d", "e", "f", "g"]), "a, b, c, d, e +2 more");
});
