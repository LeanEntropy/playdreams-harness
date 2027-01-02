// decision-id: a log numbered DL-NNN gets DL- IDs (zero padding kept), and docs/design-decisions.md
// is scanned (I182 I199 I201 I212 I218: "next: D-1" printed over 45 DL- entries or D-1..D-7).
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decisionFiles, scanDecisionIds } from "./decision-id.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function fixture(files) {
  const root = makeTempDir("decision-prefix-");
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}

test("a DL-NNN log gets the next DL- id, padded like the log", () => {
  const root = fixture({
    ".playdreams/var/civi/design-log.md": "## DL-044 Tiles\n## DL-045 Grid\nSee D-3 upstream.\n",
  });
  try {
    const r = scanDecisionIds(root);
    assert.equal(r.next, "DL-046");
    assert.equal(r.prefix, "DL");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("DL- collisions are reported by their own prefix", () => {
  const root = fixture({
    ".playdreams/var/civi/design-log.md": "## DL-086 Stamina\n",
    "docs/OPEN_QUESTIONS.md": "- **DL-086** stamina regen?\n",
  });
  try {
    const r = scanDecisionIds(root);
    assert.deepEqual(
      r.collisions.map((c) => c.id),
      ["DL-086"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("docs/design-decisions.md is scanned; a D- project is unchanged", () => {
  const root = fixture({ "docs/design-decisions.md": "## D-1 A\n## D-7 B\n" });
  try {
    assert.ok(decisionFiles(root).includes("docs/design-decisions.md"));
    const r = scanDecisionIds(root);
    assert.equal(r.next, "D-8");
    assert.equal(r.prefix, "D");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
