import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coreDocs, designDocs, projectRootOf } from "./companion-core-docs.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function tmpProject() {
  const root = makeTempDir("core-docs-");
  mkdirSync(join(root, ".playdreams/var/companion"), { recursive: true });
  return root;
}

test("projectRootOf strips the companion-dir suffix (3 levels deep)", () => {
  assert.equal(projectRootOf("/proj/.playdreams/var/companion"), "/proj");
  assert.equal(projectRootOf("C:/proj/.playdreams/var/companion/"), "C:/proj");
  assert.equal(
    projectRootOf(".playdreams/var/companion"),
    ".",
    "the bare RELATIVE default the CLI passes",
  );
  assert.equal(projectRootOf("/somewhere/else"), null);
});

test("coreDocs: Jen = ethos+art-direction, Civi = pillars+design-log; only present files; AGENT CORE", () => {
  const root = tmpProject();
  try {
    mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    writeFileSync(join(root, ".playdreams/var/jen/art-ethos.md"), "# Ethos\nwarm.");
    writeFileSync(
      join(root, ".playdreams/var/jen/art-direction.json"),
      JSON.stringify({ artStyle: "vector" }),
    );
    writeFileSync(
      join(root, ".playdreams/var/state/game-pillars.json"),
      JSON.stringify({ pillars: ["cozy"] }),
    );
    // design-log.md intentionally absent -> not emitted
    const docs = coreDocs(root);
    const byId = Object.fromEntries(docs.map((d) => [d.entry.id, d]));
    assert.deepEqual(Object.keys(byId).sort(), [
      "core-art-direction",
      "core-art-ethos",
      "core-game-pillars",
    ]);
    assert.equal(byId["core-art-ethos"].entry.author, "jen");
    assert.equal(byId["core-game-pillars"].entry.author, "civi");
    assert.ok(
      docs.every(
        (d) =>
          d.entry.kind === "core" && d.entry.core === true && d.entry.coreLabel === "AGENT CORE",
      ),
    );
    // json rendered as a fenced document block; md as a document block
    assert.match(
      byId["core-art-direction"].page.blocks[0].md,
      /```json[\s\S]*"artStyle": "vector"/,
    );
    assert.equal(byId["core-art-ethos"].page.blocks[0].md, "# Ethos\nwarm.");
    // read-only (no archive/delete controls on generated reference pages)
    assert.ok(docs.every((d) => d.page.readonly === true));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coreDocs: Art Ethos falls back to the canonical personas file when no project override", () => {
  const root = tmpProject();
  try {
    mkdirSync(join(root, ".playdreams/personas/jen"), { recursive: true });
    writeFileSync(join(root, ".playdreams/personas/jen/ART_ETHOS.md"), "# Canonical ethos");
    const ethos = coreDocs(root).find((d) => d.entry.id === "core-art-ethos");
    assert.ok(ethos, "ethos present via canonical fallback");
    assert.equal(ethos.page.blocks[0].md, "# Canonical ethos");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("designDocs: GDD + a Features Docs index; feature pages are navHidden + titled by their H1", () => {
  const root = tmpProject();
  try {
    mkdirSync(join(root, "docs/features"), { recursive: true });
    writeFileSync(join(root, "docs/GDD.md"), "# GDD\ncore loop.");
    writeFileSync(
      join(root, "docs/features/match-board.md"),
      "# F-BOARD — Core Matching Board\n\nbody text.",
    );
    writeFileSync(join(root, "docs/features/shop.md"), "# Shop");
    const docs = designDocs(root);
    const byId = Object.fromEntries(docs.map((d) => [d.entry.id, d]));
    assert.ok(byId.gdd && byId["feature-match-board"] && byId["feature-shop"]);
    assert.ok(byId.features, "the Features Docs index entry exists");
    assert.ok(!byId["game-design"], "the old per-feature hub is gone");
    assert.ok(docs.every((d) => d.entry.author === "Game Design" && d.entry.kind === "design"));

    // GDD + the index are NAV-level (not hidden); each feature page IS navHidden.
    assert.equal(byId.gdd.entry.navHidden, false);
    assert.equal(byId.features.entry.navHidden, false);
    assert.equal(byId.features.entry.pinned, true);
    assert.equal(byId["feature-match-board"].entry.navHidden, true);
    assert.equal(byId["feature-shop"].entry.navHidden, true);

    // a feature's title comes from its own first H1 (full, recognizable) and that
    // heading is stripped from the body (the page-head already shows the name).
    assert.equal(byId["feature-match-board"].entry.title, "F-BOARD — Core Matching Board");
    assert.ok(
      !/^#\s/m.test(byId["feature-match-board"].page.blocks[0].md),
      "leading H1 stripped from body",
    );
    assert.match(byId["feature-match-board"].page.blocks[0].md, /body text\./);

    // the index lists EVERY feature with its FULL title (no truncation).
    const idx = byId.features.page.blocks[0].md;
    assert.match(idx, /\[F-BOARD — Core Matching Board\]\(feature-match-board\.html\)/);
    assert.match(idx, /\[Shop\]\(feature-shop\.html\)/);
    assert.ok(!/\[GDD\]/.test(idx), "GDD is its own nav entry, not in the features index");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("designDocs: GDD alone (no features) -> no Features Docs index", () => {
  const root = tmpProject();
  try {
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/GDD.md"), "# GDD\ncore loop.");
    const ids = designDocs(root).map((d) => d.entry.id);
    assert.deepEqual(ids, ["gdd"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("designDocs: no GDD and no features -> nothing (no empty hub)", () => {
  const root = tmpProject();
  try {
    assert.deepEqual(designDocs(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
