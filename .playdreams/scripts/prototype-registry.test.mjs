// .playdreams/scripts/prototype-registry.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  appendRawEvent,
  buildIndex,
  cmdNew,
  cmdPromote,
  cmdSetStatus,
  cmdSwitch,
  cmdTag,
  copyTemplateInto,
  findPrototypes,
  formatFind,
  formatList,
  indexPath,
  isValidSlug,
  logPath,
  normalizeKeyword,
  PROMOTE_ENGINES,
  protoDir,
  readIndex,
  readLog,
  rebuildIndex,
  setPackageName,
  templateDirFor,
  writeIndexAtomic,
} from "./prototype-registry.mjs";

function makeRoot() {
  return makeTempDir("proto-registry-");
}

// A minimal synthetic "phaser-vite" template — content doesn't matter, only
// structure (a package.json to rename + junk dirs that must never be copied).
function seedFakeTemplate(root, framework = "phaser") {
  const dir = templateDirFor(framework, root);
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "somepkg"), { recursive: true });
  mkdirSync(join(dir, "dist"), { recursive: true });
  mkdirSync(join(dir, "test-results"), { recursive: true });
  mkdirSync(join(dir, "playwright-report"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "template-seed", version: "0.1.0" }, null, 2),
  );
  writeFileSync(join(dir, "src", "main.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "node_modules", "somepkg", "index.js"), "module.exports = {};\n");
  writeFileSync(join(dir, "dist", "bundle.js"), "// built\n");
  return dir;
}

test("isValidSlug accepts kebab-case, rejects everything else", () => {
  assert.equal(isValidSlug("first-light"), true);
  assert.equal(isValidSlug("arena2"), true);
  assert.equal(isValidSlug("a"), true);
  assert.equal(isValidSlug("First-Light"), false); // uppercase
  assert.equal(isValidSlug("first_light"), false); // underscore
  assert.equal(isValidSlug("-first-light"), false); // leading hyphen
  assert.equal(isValidSlug("first-light-"), false); // trailing hyphen
  assert.equal(isValidSlug("first--light"), false); // doubled hyphen
  assert.equal(isValidSlug(""), false);
  assert.equal(isValidSlug(undefined), false);
});

test("templateDirFor maps framework to its own directory name (three -> threejs-vite)", () => {
  const root = makeRoot();
  try {
    assert.ok(
      templateDirFor("phaser", root)
        .replaceAll("\\", "/")
        .endsWith("engines/web/templates/phaser-vite"),
    );
    assert.ok(
      templateDirFor("three", root)
        .replaceAll("\\", "/")
        .endsWith("engines/web/templates/threejs-vite"),
    );
    assert.throws(() => templateDirFor("godot", root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("copyTemplateInto excludes junk dirs (node_modules/dist/test-results/playwright-report)", () => {
  const root = makeRoot();
  try {
    const src = seedFakeTemplate(root);
    const dest = join(root, "prototypes", "sample");
    const copied = copyTemplateInto(src, dest);
    assert.ok(copied.includes("package.json"));
    assert.ok(copied.includes("src/main.ts"));
    assert.ok(!copied.some((r) => r.startsWith("node_modules/")));
    assert.ok(!copied.some((r) => r.startsWith("dist/")));
    assert.ok(!copied.some((r) => r.startsWith("test-results/")));
    assert.ok(!copied.some((r) => r.startsWith("playwright-report/")));
    assert.ok(!existsSync(join(dest, "node_modules")));
    assert.ok(existsSync(join(dest, "src", "main.ts")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setPackageName rewrites only the name field", () => {
  const root = makeRoot();
  try {
    const dest = join(root, "pkgtest");
    mkdirSync(dest, { recursive: true });
    writeFileSync(
      join(dest, "package.json"),
      JSON.stringify({ name: "old", version: "9.9.9" }, null, 2),
    );
    setPackageName(dest, "new-slug");
    const pkg = JSON.parse(readFileSync(join(dest, "package.json"), "utf8"));
    assert.equal(pkg.name, "new-slug");
    assert.equal(pkg.version, "9.9.9");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildIndex replays created/switched/status events; unknown ids/events are ignored", () => {
  const now = "2026-07-03T00:00:00.000Z";
  const events = [
    {
      v: 1,
      ts: now,
      event: "created",
      id: "a",
      name: "A",
      framework: "phaser",
      dir: "prototypes/a",
      keywords: ["x"],
    },
    { v: 1, ts: now, event: "switched", id: "a" },
    {
      v: 1,
      ts: now,
      event: "created",
      id: "b",
      name: "B",
      framework: "three",
      dir: "prototypes/b",
      keywords: [],
    },
    { v: 1, ts: now, event: "switched", id: "b" },
    { v: 1, ts: now, event: "status", id: "b", status: "parked" },
    { v: 1, ts: now, event: "status", id: "ghost", status: "dead" }, // no such prototype: ignored
    { v: 1, ts: now, event: "mystery-future-event", id: "a" }, // unknown kind: ignored
  ];
  const idx = buildIndex(events);
  assert.equal(idx.schemaVersion, 1);
  assert.equal(idx.active, "b");
  assert.equal(idx.prototypes.a.status, "active");
  assert.equal(idx.prototypes.b.status, "parked");
  assert.deepEqual(idx.prototypes.a.keywords, ["x"]);
  assert.equal(idx.prototypes.ghost, undefined);
});

test("new -> list -> switch -> status end-to-end against a temp root", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    const fixedNow = () => "2026-07-03T12:00:00.000Z";

    const afterNew = cmdNew(
      root,
      {
        id: "first-light",
        name: "First Light",
        framework: "phaser",
        keywords: ["arena", "collect"],
      },
      fixedNow,
    );
    assert.equal(afterNew.active, "first-light");
    assert.equal(afterNew.prototypes["first-light"].framework, "phaser");
    assert.equal(afterNew.prototypes["first-light"].createdAt, "2026-07-03T12:00:00.000Z");
    assert.deepEqual(afterNew.prototypes["first-light"].keywords, ["arena", "collect"]);
    assert.equal(existsSync(join(protoDir(root), "first-light", "src", "main.ts")), true);
    const pkg = JSON.parse(
      readFileSync(join(protoDir(root), "first-light", "package.json"), "utf8"),
    );
    assert.equal(pkg.name, "first-light");

    // duplicate id rejected
    assert.throws(() => cmdNew(root, { id: "first-light" }), /already exists/);
    // invalid slug rejected
    assert.throws(() => cmdNew(root, { id: "Not_Valid" }), /invalid --id/);
    // unknown framework rejected
    assert.throws(
      () => cmdNew(root, { id: "another-one", framework: "unreal" }),
      /unknown --framework/,
    );

    // a second prototype, then list + switch + status
    const afterSecond = cmdNew(root, { id: "second-one", framework: "phaser" }, fixedNow);
    assert.equal(afterSecond.active, "second-one"); // new always becomes active

    const listing = formatList(readIndex(root));
    assert.match(listing, /first-light/);
    assert.match(listing, /second-one/);

    const afterSwitch = cmdSwitch(root, "first-light", fixedNow);
    assert.equal(afterSwitch.active, "first-light");
    assert.throws(() => cmdSwitch(root, "no-such-id"), /no such prototype/);

    const afterStatus = cmdSetStatus(root, "second-one", "parked", fixedNow);
    assert.equal(afterStatus.prototypes["second-one"].status, "parked");
    assert.throws(() => cmdSetStatus(root, "second-one", "not-a-status"), /unknown status/);
    assert.throws(() => cmdSetStatus(root, "no-such-id", "dead"), /no such prototype/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rebuild reproduces the index purely from the log (registry.json deleted)", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    cmdNew(
      root,
      { id: "alpha", framework: "phaser", keywords: ["k1"] },
      () => "2026-07-03T00:00:00.000Z",
    );
    cmdNew(root, { id: "beta", framework: "phaser" }, () => "2026-07-03T00:01:00.000Z");
    cmdSetStatus(root, "alpha", "promoted", () => "2026-07-03T00:02:00.000Z", { force: true });
    const before = readIndex(root);

    rmSync(indexPath(root), { force: true });
    assert.equal(existsSync(indexPath(root)), false);

    const rebuilt = rebuildIndex(root);
    assert.deepEqual(rebuilt, before);
    assert.equal(existsSync(indexPath(root)), true);

    // readIndex() also self-heals when the index file is simply missing.
    rmSync(indexPath(root), { force: true });
    assert.deepEqual(readIndex(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readIndex self-heals from a corrupt registry.json (log is truth)", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    cmdNew(root, { id: "gamma", framework: "phaser" }, () => "2026-07-03T00:00:00.000Z");
    writeFileSync(indexPath(root), "{ not json ][");
    const idx = readIndex(root);
    assert.equal(idx.prototypes.gamma.framework, "phaser");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeIndexAtomic never leaves a partial file behind and always parses", () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 5; i++) {
      writeIndexAtomic(root, { schemaVersion: 1, active: `p${i}`, prototypes: {} });
      assert.equal(existsSync(`${indexPath(root)}.tmp`), false);
      const parsed = JSON.parse(readFileSync(indexPath(root), "utf8"));
      assert.equal(parsed.active, `p${i}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readLog skips malformed lines instead of throwing", () => {
  const root = makeRoot();
  try {
    mkdirSync(protoDir(root), { recursive: true });
    writeFileSync(
      logPath(root),
      `${JSON.stringify({ v: 1, ts: "t", event: "created", id: "ok", framework: "phaser", dir: "prototypes/ok" })}\nnot valid json\n\n`,
    );
    const events = readLog(root);
    assert.equal(events.length, 1);
    assert.equal(events[0].id, "ok");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("appendRawEvent appends newline-delimited JSON", () => {
  const root = makeRoot();
  try {
    appendRawEvent(root, { v: 1, ts: "t1", event: "created", id: "x" });
    appendRawEvent(root, { v: 1, ts: "t2", event: "switched", id: "x" });
    const events = readLog(root);
    assert.equal(events.length, 2);
    assert.equal(events[1].event, "switched");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Phase 2: framework->template mapping error ----

test("cmdNew errors clearly (naming the missing path) when the mapped template dir doesn't exist", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser"); // only phaser-vite exists — threejs-vite is not seeded
    assert.throws(
      () => cmdNew(root, { id: "three-attempt", framework: "three" }),
      (err) => {
        assert.match(err.message, /threejs-vite/);
        return true;
      },
    );
    // and the default (phaser) still works fine against the same root
    const idx = cmdNew(
      root,
      { id: "phaser-attempt", framework: "phaser" },
      () => "2026-07-03T00:00:00.000Z",
    );
    assert.equal(idx.prototypes["phaser-attempt"].framework, "phaser");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Phase 2: find ----

test("findPrototypes: case-insensitive substring match over id/name/framework/keywords, multi-term is AND", () => {
  const now = "2026-07-03T00:00:00.000Z";
  const events = [
    {
      v: 1,
      ts: now,
      event: "created",
      id: "first-light",
      name: "First Light",
      framework: "phaser",
      dir: "prototypes/first-light",
      keywords: ["arena", "collect"],
    },
    {
      v: 1,
      ts: now,
      event: "created",
      id: "orbit-run",
      name: "Orbit Run",
      framework: "three",
      dir: "prototypes/orbit-run",
      keywords: ["space", "arena"],
    },
    {
      v: 1,
      ts: now,
      event: "created",
      id: "puzzle-box",
      name: "Puzzle Box",
      framework: "phaser",
      dir: "prototypes/puzzle-box",
      keywords: ["puzzle"],
    },
  ];
  const idx = buildIndex(events);

  // single term matches across id/name/framework/keywords
  assert.deepEqual(
    findPrototypes(idx, ["ARENA"])
      .map((r) => r.id)
      .sort(),
    ["first-light", "orbit-run"],
  );
  assert.deepEqual(
    findPrototypes(idx, ["three"]).map((r) => r.id),
    ["orbit-run"],
  );
  assert.deepEqual(
    findPrototypes(idx, ["Orbit"]).map((r) => r.id),
    ["orbit-run"],
  );
  assert.deepEqual(
    findPrototypes(idx, ["puzzle"]).map((r) => r.id),
    ["puzzle-box"],
  );

  // multi-term is AND: both must match, on the same or different fields
  assert.deepEqual(
    findPrototypes(idx, ["arena", "phaser"]).map((r) => r.id),
    ["first-light"],
  );
  assert.deepEqual(
    findPrototypes(idx, ["arena", "three"]).map((r) => r.id),
    ["orbit-run"],
  );
  assert.deepEqual(findPrototypes(idx, ["arena", "puzzle"]), []);

  // no terms returns everything; empty index/no match returns []
  assert.equal(findPrototypes(idx, []).length, 3);
  assert.deepEqual(findPrototypes(idx, ["no-such-keyword"]), []);
});

test("formatFind: same table shape as list, distinct empty message", () => {
  const now = "2026-07-03T00:00:00.000Z";
  const idx = buildIndex([
    {
      v: 1,
      ts: now,
      event: "created",
      id: "alpha",
      name: "Alpha",
      framework: "phaser",
      dir: "prototypes/alpha",
      keywords: [],
    },
  ]);
  assert.equal(formatFind([], null), "(no matches)");
  const found = formatFind(findPrototypes(idx, ["alpha"]), idx.active);
  assert.match(found, /^ID\s+FRAMEWORK\s+STATUS\s+ACTIVE/);
  assert.match(found, /alpha/);
});

// ---- Phase 2: tag ----

test("normalizeKeyword: kebab-lowercase, collapses non-alnum runs, trims edges", () => {
  assert.equal(normalizeKeyword("Arena Mode"), "arena-mode");
  assert.equal(normalizeKeyword("arena_mode"), "arena-mode");
  assert.equal(normalizeKeyword("  Collect!!  "), "collect");
  assert.equal(normalizeKeyword("already-kebab"), "already-kebab");
  assert.equal(normalizeKeyword("--edge--"), "edge");
});

test("cmdTag: add normalizes+dedupes, remove drops keywords, appends a tagged event", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    const fixedNow = () => "2026-07-03T12:00:00.000Z";
    cmdNew(root, { id: "first-light", framework: "phaser", keywords: ["arena"] }, fixedNow);

    const afterAdd = cmdTag(
      root,
      "first-light",
      { add: ["Collect", "collect", "Boss Fight"] },
      fixedNow,
    );
    assert.deepEqual(afterAdd.prototypes["first-light"].keywords, [
      "arena",
      "collect",
      "boss-fight",
    ]);

    const afterRemove = cmdTag(root, "first-light", { add: [], remove: ["Arena"] }, fixedNow);
    assert.deepEqual(afterRemove.prototypes["first-light"].keywords, ["collect", "boss-fight"]);

    // no-such-id refused
    assert.throws(() => cmdTag(root, "no-such-id", { add: ["x"] }), /no such prototype/);

    // the log recorded a "tagged" event
    const events = readLog(root);
    assert.ok(events.some((e) => e.event === "tagged" && e.id === "first-light"));

    // rebuild from the log alone reproduces the same keywords
    const rebuilt = rebuildIndex(root);
    assert.deepEqual(rebuilt.prototypes["first-light"].keywords, ["collect", "boss-fight"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Phase 2: promote (registry side only) ----

test("cmdPromote: happy path sets status=promoted + promotedTo, refuses a double-promote, --force overrides", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    const fixedNow = () => "2026-07-03T12:00:00.000Z";
    cmdNew(root, { id: "first-light", framework: "phaser" }, fixedNow);

    const afterPromote = cmdPromote(root, "first-light", "godot", {}, fixedNow);
    assert.equal(afterPromote.prototypes["first-light"].status, "promoted");
    assert.deepEqual(afterPromote.prototypes["first-light"].promotedTo, {
      engine: "godot",
      at: "2026-07-03T12:00:00.000Z",
    });

    // double-promote refused without --force
    assert.throws(() => cmdPromote(root, "first-light", "unity", {}, fixedNow), /already promoted/);

    // --force allows re-promoting (e.g. to a different engine)
    const laterNow = () => "2026-07-03T13:00:00.000Z";
    const forced = cmdPromote(root, "first-light", "unity", { force: true }, laterNow);
    assert.deepEqual(forced.prototypes["first-light"].promotedTo, {
      engine: "unity",
      at: "2026-07-03T13:00:00.000Z",
    });

    // unknown --to rejected
    assert.throws(
      () => cmdPromote(root, "first-light", "unreal", { force: true }, fixedNow),
      /unknown --to/,
    );
    // no-such-id refused
    assert.throws(() => cmdPromote(root, "no-such-id", "godot"), /no such prototype/);

    assert.deepEqual(PROMOTE_ENGINES, ["godot", "unity"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Phase 2: status validation (promoted is promote-command-only) ----

test("cmdSetStatus: rejects invalid values, refuses direct 'promoted' without --force", () => {
  const root = makeRoot();
  try {
    seedFakeTemplate(root, "phaser");
    const fixedNow = () => "2026-07-03T12:00:00.000Z";
    cmdNew(root, { id: "first-light", framework: "phaser" }, fixedNow);

    assert.throws(() => cmdSetStatus(root, "first-light", "shipped", fixedNow), /unknown status/);
    assert.throws(
      () => cmdSetStatus(root, "first-light", "promoted", fixedNow),
      /can only be set via the "promote" command/,
    );

    // --force overrides the guard (bypasses recording promotedTo, unlike cmdPromote)
    const forced = cmdSetStatus(root, "first-light", "promoted", fixedNow, { force: true });
    assert.equal(forced.prototypes["first-light"].status, "promoted");

    // the ordinary statuses still work without --force
    const parked = cmdSetStatus(root, "first-light", "parked", fixedNow, { force: true });
    assert.equal(parked.prototypes["first-light"].status, "parked");
    const active = cmdSetStatus(root, "first-light", "active", fixedNow);
    assert.equal(active.prototypes["first-light"].status, "active");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
