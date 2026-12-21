import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decisionFiles, scanDecisionIds } from "./decision-id.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const SCRIPT = fileURLToPath(new URL("./decision-id.mjs", import.meta.url));

function fixture(files) {
  const root = makeTempDir("decision-id-");
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}

const LOG = "## D-11 Use tiles\nbody\n\n## D-12 Grid size\nSupersedes D-11.\n";
const OQ = "# Open questions\n\n- **D-12** Should combos chain?\n- D-13: Undo budget\n";

test("two logs sharing D-12 report the collision and return D-14 as next", () => {
  const root = fixture({
    ".playdreams/var/civi/design-log.md": LOG,
    "docs/OPEN_QUESTIONS.md": OQ,
  });
  try {
    const r = scanDecisionIds(root);
    assert.equal(r.next, "D-14");
    assert.equal(r.collisions.length, 1);
    assert.equal(r.collisions[0].id, "D-12");
    assert.deepEqual(r.collisions[0].files, [
      ".playdreams/var/civi/design-log.md",
      "docs/OPEN_QUESTIONS.md",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a reference to another file's ID is not a collision", () => {
  const root = fixture({
    ".playdreams/var/civi/design-log.md": LOG,
    "docs/OPEN_QUESTIONS.md": "- D-20: Lives\n  see D-12 for the grid\n",
  });
  try {
    const r = scanDecisionIds(root);
    assert.deepEqual(r.collisions, []);
    assert.equal(r.next, "D-21");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("finds OPEN_QUESTIONS*.md anywhere under docs/ and starts at D-1 when empty", () => {
  const root = fixture({
    "docs/sub/OPEN_QUESTIONS-art.md": "- D-3: x\n",
    "docs/other.md": "- D-99: no\n",
  });
  try {
    assert.deepEqual(decisionFiles(root), ["docs/sub/OPEN_QUESTIONS-art.md"]);
    assert.equal(scanDecisionIds(root).next, "D-4");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const empty = fixture({});
  try {
    assert.equal(scanDecisionIds(empty).next, "D-1");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("CLI prints the next ID and the collisions; --json emits the record", () => {
  const root = fixture({
    ".playdreams/var/civi/design-log.md": LOG,
    "docs/OPEN_QUESTIONS.md": OQ,
  });
  try {
    const out = execFileSync(process.execPath, [SCRIPT, "--root", root], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.match(out, /^next: D-14$/m);
    assert.match(out, /collision: D-12 .*design-log\.md.*OPEN_QUESTIONS\.md/);
    const json = JSON.parse(
      execFileSync(process.execPath, [SCRIPT, "--root", root, "--json"], {
        windowsHide: true,
        encoding: "utf8",
      }),
    );
    assert.equal(json.next, "D-14");
    assert.equal(json.highest, 13);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
