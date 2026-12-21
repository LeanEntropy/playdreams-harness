import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkSheet,
  enforceCharacterBaseline,
  recordBaseline,
  recordRejected,
  recordView,
} from "./jen-character-sheet.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function project() {
  const root = makeTempDir("charsheet-");
  mkdirSync(join(root, "art", "hero"), { recursive: true });
  for (const f of ["baseline.png", "front.png", "try-3.png"])
    writeFileSync(join(root, "art", "hero", f), f);
  return root;
}
const now = () => "2026-09-26T10:00:00Z";
const CLI = join(dirname(fileURLToPath(import.meta.url)), "jen-character-sheet.mjs");

test("baseline, view and rejection are recorded and the sheet validates", () => {
  const root = project();
  try {
    recordBaseline({
      name: "hero",
      image: "art/hero/baseline.png",
      brief: "fox courier",
      root,
      now,
    });
    recordView({ name: "hero", view: "front", image: "art/hero/front.png", root, now });
    const sheet = recordRejected({
      name: "hero",
      image: "art/hero/try-3.png",
      reason: "scarf went blue",
      root,
      now,
    });
    assert.equal(sheet.status, "approved");
    assert.equal(sheet.views[0].derivedFrom, "baseline");
    assert.deepEqual(checkSheet(sheet, { root }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a baseline edited on disk after approval fails the check", () => {
  const root = project();
  try {
    const sheet = recordBaseline({
      name: "hero",
      image: "art/hero/baseline.png",
      brief: "b",
      root,
      now,
    });
    writeFileSync(join(root, "art", "hero", "baseline.png"), "changed");
    assert.match(checkSheet(sheet, { root }).join("\n"), /baseline.*sha256/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a view derived from anything but the baseline is a schema error", () => {
  const root = project();
  try {
    const sheet = recordBaseline({
      name: "hero",
      image: "art/hero/baseline.png",
      brief: "b",
      root,
      now,
    });
    sheet.views = [{ ...sheet.baseline, name: "side", derivedFrom: "try-3" }];
    assert.match(checkSheet(sheet, { root }).join("\n"), /derivedFrom/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generation refs: the baseline is injected; the last attempt is refused", () => {
  const root = project();
  try {
    recordBaseline({ name: "hero", image: "art/hero/baseline.png", brief: "b", root, now });
    recordRejected({ name: "hero", image: "art/hero/try-3.png", reason: "blue scarf", root, now });
    const [item] = enforceCharacterBaseline([{ prompt: "hero waving", character: "hero" }], {
      root,
    });
    assert.deepEqual(item.refs, [{ role: "character", path: join(root, "art/hero/baseline.png") }]);
    const bad = [
      {
        prompt: "p",
        character: "hero",
        refs: [{ role: "character", path: join(root, "art/hero/try-3.png") }],
      },
    ];
    assert.throws(() => enforceCharacterBaseline(bad, { root }), /rejected.*approved baseline/);
    assert.throws(
      () => enforceCharacterBaseline([{ prompt: "p", character: "villain" }], { root }),
      /no character sheet/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("path comparison ignores case on Windows only", () => {
  const root = project();
  try {
    recordBaseline({ name: "hero", image: "art/hero/baseline.png", brief: "b", root, now });
    const upper = [
      {
        prompt: "p",
        character: "hero",
        refs: [{ role: "character", path: join(root, "ART/hero/BASELINE.png") }],
      },
    ];
    assert.equal(enforceCharacterBaseline(upper, { root, platform: "win32" }).length, 1);
    assert.throws(
      () => enforceCharacterBaseline(upper, { root, platform: "linux" }),
      /not the approved baseline/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Baseline ancestry: every view pins the baseline sha256 + revision it was derived from; replacing
// the baseline marks the old views stale (kept as history) until each is explicitly re-recorded.
function withProject(fn) {
  const root = project();
  writeFileSync(join(root, "art", "hero", "b.png"), "baseline-b");
  const ref = (p) => [
    { prompt: "p", character: "hero", refs: [{ role: "character", path: join(root, p) }] },
  ];
  const base = (image) => recordBaseline({ name: "hero", image, brief: "b", root, now });
  const view = (v, image) => recordView({ name: "hero", view: v, image, root, now });
  try {
    fn({ root, ref, base, view });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a view pins the parent baseline sha256 and revision; an unchanged baseline keeps it usable", () =>
  withProject(({ root, ref, base, view }) => {
    const first = base("art/hero/baseline.png");
    assert.equal(first.baseline.revision, 1);
    const sheet = view("front", "art/hero/front.png");
    assert.equal(sheet.views[0].parentSha256, first.baseline.sha256);
    assert.equal(sheet.views[0].parentRevision, 1);
    const again = base("art/hero/baseline.png");
    assert.equal(again.baseline.revision, 1);
    assert.deepEqual(checkSheet(again, { root }), []);
    assert.equal(enforceCharacterBaseline(ref("art/hero/front.png"), { root }).length, 1);
  }));

test("replacing the baseline keeps old views as stale history and refuses them", () =>
  withProject(({ root, ref, base, view }) => {
    base("art/hero/baseline.png");
    view("front", "art/hero/front.png");
    const sheet = base("art/hero/b.png");
    assert.equal(sheet.baseline.revision, 2);
    assert.equal(sheet.views.length, 1);
    assert.equal(sheet.views[0].stale, true);
    assert.deepEqual(checkSheet(sheet, { root }), []);
    assert.throws(
      () => enforceCharacterBaseline(ref("art/hero/front.png"), { root }),
      /stale.*revision 1.*revision 2.*re-record/,
    );
    assert.equal(enforceCharacterBaseline(ref("art/hero/b.png"), { root }).length, 1);
  }));

test("A -> B -> A does not revive views derived from the first A", () =>
  withProject(({ root, ref, base, view }) => {
    base("art/hero/baseline.png");
    view("front", "art/hero/front.png");
    base("art/hero/b.png");
    const sheet = base("art/hero/baseline.png");
    assert.equal(sheet.baseline.revision, 3);
    assert.equal(sheet.views[0].stale, true);
    assert.throws(() => enforceCharacterBaseline(ref("art/hero/front.png"), { root }), /stale/);
  }));

test("only an explicit re-record at the current revision clears a stale view", () =>
  withProject(({ root, ref, base, view }) => {
    base("art/hero/baseline.png");
    view("front", "art/hero/front.png");
    base("art/hero/b.png");
    const sheet = view("front", "art/hero/front.png");
    const current = sheet.views.filter((v) => !v.stale);
    assert.equal(current.length, 1);
    assert.equal(current[0].parentRevision, 2);
    assert.equal(sheet.views.filter((v) => v.stale).length, 1, "history is kept");
    assert.deepEqual(checkSheet(sheet, { root }), []);
    assert.equal(enforceCharacterBaseline(ref("art/hero/front.png"), { root }).length, 1);
  }));

test("a view edited on disk after approval fails the check", () =>
  withProject(({ root, base, view }) => {
    base("art/hero/baseline.png");
    const sheet = view("front", "art/hero/front.png");
    writeFileSync(join(root, "art", "hero", "front.png"), "changed");
    assert.match(checkSheet(sheet, { root }).join("\n"), /view front.*sha256/);
  }));

test("a current view whose recorded parent is not the current baseline fails the check", () =>
  withProject(({ root, base, view }) => {
    base("art/hero/baseline.png");
    const sheet = view("front", "art/hero/front.png");
    sheet.views[0].parentRevision = 7;
    assert.match(checkSheet(sheet, { root }).join("\n"), /view front.*revision 7.*re-record/);
  }));

test("a legacy view with no ancestry parses, but is refused with a re-record message", () =>
  withProject(({ root, ref, base }) => {
    const sheet = base("art/hero/baseline.png");
    const { revision, ...legacyBaseline } = sheet.baseline;
    const legacy = {
      ...sheet,
      baseline: legacyBaseline,
      views: [{ ...pinOf(root, "art/hero/front.png"), name: "front", derivedFrom: "baseline" }],
    };
    writeFileSync(
      join(root, ".playdreams/var/jen/character-sheet-hero.json"),
      JSON.stringify(legacy),
    );
    const errors = checkSheet(legacy, { root }).join("\n");
    assert.doesNotMatch(errors, /expected|not allowed|required/);
    assert.match(errors, /view front.*no recorded baseline ancestry.*re-record/);
    assert.throws(
      () => enforceCharacterBaseline(ref("art/hero/front.png"), { root }),
      /no recorded baseline ancestry.*re-record/,
    );
  }));

function pinOf(root, path) {
  const sha = createHash("sha256")
    .update(readFileSync(join(root, path)))
    .digest("hex");
  return { path, sha256: sha, approvedAt: now() };
}

test("a malformed or truncated sheet fails closed: generation refuses, validate fails cleanly", () =>
  withProject(({ root, ref, base }) => {
    base("art/hero/baseline.png");
    const p = join(root, ".playdreams/var/jen/character-sheet-hero.json");
    for (const broken of ['{"schemaVersion": 1, "name": "he', "not json"]) {
      writeFileSync(p, broken);
      assert.throws(
        () => enforceCharacterBaseline(ref("art/hero/baseline.png"), { root }),
        (e) => /character-sheet-hero\.json is not valid JSON.*re-record/.test(e.message),
      );
      const r = spawnSync(process.execPath, [CLI, "validate", "--name", "hero"], {
        windowsHide: true,
        cwd: root,
        encoding: "utf8",
      });
      assert.notEqual(r.status, 0);
      assert.match(r.stdout + r.stderr, /not valid JSON/);
      assert.doesNotMatch(r.stderr, /\n\s+at /, "no raw stack trace");
    }
  }));

test("sheet writes are atomic: no temp file is left beside the sheet", () =>
  withProject(({ root, base, view }) => {
    base("art/hero/baseline.png");
    view("front", "art/hero/front.png");
    assert.deepEqual(readdirSync(join(root, ".playdreams/var/jen")), ["character-sheet-hero.json"]);
  }));
