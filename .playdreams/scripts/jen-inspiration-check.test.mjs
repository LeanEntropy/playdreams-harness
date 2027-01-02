import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkRecord, newestRecord, surfaceProblem } from "./jen-inspiration-check.mjs";
import { draw } from "./jen-wildcard.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(
  readFileSync(join(HERE, "..", "ui-schemas", "inspiration-schema.json"), "utf8"),
);

const facets = ["domain", "strategy"];
const direction = (title, position) => ({
  title,
  position,
  intent: "i",
  winsFor: "w",
  failsWhen: "f",
  givesUp: "g",
});

function good() {
  return {
    schemaVersion: 1,
    topic: "world map",
    surface: "art-direction",
    prime: {
      locked: ["16:9"],
      open: "depiction",
      hit: "regions read apart in grayscale",
      reflex: "candy islands",
      secondReflex: "muted candy islands",
    },
    widen: { wildcard: { seed: 42, facets, cards: draw(3, facets, 42) } },
    choose: {
      axis: "depiction",
      directions: [
        direction("Survey chart", "cartographic"),
        direction("Diorama", "physical"),
        direction("Woodcut", "printed"),
      ],
      discards: [{ idea: "pixel islands", why: "reads as the reflex" }],
      escapeHatch: "none of these",
    },
    pick: { title: "Diorama", provisional: false },
  };
}

test("a complete record passes", () => {
  assert.deepEqual(checkRecord(good(), schema), []);
});

test("an invented wildcard draw fails the replay", () => {
  const r = good();
  r.widen.wildcard.cards[0].domain = "something the agent made up";
  assert.match(checkRecord(r, schema).join("\n"), /does not replay/);
});

test("options must be 2..5, distinct, and never the reflex", () => {
  const one = good();
  one.choose.directions = one.choose.directions.slice(0, 1);
  assert.match(checkRecord(one, schema).join("\n"), /2 to 5 directions/);
  const dup = good();
  dup.choose.directions[1].position = "cartographic";
  assert.match(checkRecord(dup, schema).join("\n"), /position/);
  const reflex = good();
  reflex.choose.directions[0].title = "Candy Islands";
  assert.match(checkRecord(reflex, schema).join("\n"), /reflex/);
});

test("discards are required, and the pick must name a direction or the escape hatch", () => {
  const r = good();
  r.choose.discards = [];
  r.pick.title = "Something else";
  const errs = checkRecord(r, schema).join("\n");
  assert.match(errs, /discard/);
  assert.match(errs, /pick/);
});

// Research rule (doctrine § MCP consultation): a proposal built on outside references must have
// LOOKED at them. Citing references without a listed, existing image/frame fails.
function cited() {
  const r = good();
  r.choose.directions[0].references = ["Monument Valley title screen"];
  return r;
}

test("references cited with no examined visual fail the research rule", () => {
  const errs = checkRecord(cited(), schema).join("\n");
  assert.match(errs, /visualSources/);
  assert.match(errs, /stop and tell the user/);
});

test("references cited pass once the examined frames exist on disk", () => {
  const root = makeTempDir("insp-vis-");
  try {
    mkdirSync(join(root, "refs"), { recursive: true });
    writeFileSync(join(root, "refs", "mv-title.png"), "png");
    const r = cited();
    r.visualSources = {
      examined: [{ path: "refs/mv-title.png", of: "Monument Valley title screen" }],
    };
    assert.deepEqual(checkRecord(r, schema, { root }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an examined path that is missing or not an image fails", () => {
  const root = makeTempDir("insp-vis-");
  try {
    writeFileSync(join(root, "notes.md"), "text");
    const r = cited();
    r.visualSources = {
      examined: [
        { path: "refs/never-fetched.png", of: "a" },
        { path: "notes.md", of: "b" },
      ],
    };
    const errs = checkRecord(r, schema, { root }).join("\n");
    assert.match(errs, /never-fetched\.png.*does not exist/);
    assert.match(errs, /notes\.md.*not an image/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Gate A path (surfaceProblem) resolves examined visuals against the project root", () => {
  const root = makeTempDir("insp-gate-");
  try {
    const dir = join(root, ".playdreams", "var", "jen", "inspiration");
    mkdirSync(dir, { recursive: true });
    const r = cited();
    r.visualSources = { examined: [{ path: "refs/frame.png", of: "title screen" }] };
    writeFileSync(join(dir, "a.json"), JSON.stringify(r));
    assert.match(surfaceProblem(root, "art-direction"), /refs\/frame\.png.*does not exist/);
    mkdirSync(join(root, "refs"));
    writeFileSync(join(root, "refs", "frame.png"), "png");
    assert.equal(surfaceProblem(root, "art-direction"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("text-only passes only with the user's explicit words recorded", () => {
  const r = cited();
  r.visualSources = { examined: [], textOnlyApprovedByUser: "   " };
  assert.match(checkRecord(r, schema).join("\n"), /visualSources/);
  r.visualSources.textOnlyApprovedByUser = "go ahead from the descriptions, no screenshots needed";
  assert.deepEqual(checkRecord(r, schema), []);
});

const patternSpec = () => ({
  schema_version: 1,
  screen: "shop",
  presentation: "modal",
  layout: "title, offer grid, close",
  hierarchy: ["best offer", "close"],
  states: [
    { id: "loading", need: "n/a", why: "local catalogue" },
    { id: "empty", need: "n/a", why: "never empty" },
    { id: "error", need: "n/a", why: "no network" },
  ],
  entry: [{ from: "map", trigger: "coins" }],
  exit: [{ to: "back", trigger: "close" }],
  monetization_hook: { type: "none" },
  pattern_not_pixels: { borrowed: ["best offer first"], must_differ: ["all art"] },
  sources: [{ id: "user:shop sketch", path: "refs/shop.png" }],
});

test("a cited pattern spec must exist and pass pattern-check (Gate A reads the same check)", () => {
  const root = makeTempDir("insp-pattern-");
  try {
    const rel = ".playdreams/var/jen/ui-patterns/shop.json";
    const r = { ...good(), patternSpecs: [rel] };
    assert.match(
      checkRecord(r, schema, { root }).join("\n"),
      /patternSpecs: ".*shop\.json" does not exist/,
    );
    mkdirSync(join(root, ".playdreams", "var", "jen", "ui-patterns"), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify({ ...patternSpec(), exit: [] }));
    assert.match(checkRecord(r, schema, { root }).join("\n"), /patternSpecs: ".*shop\.json": exit/);
    mkdirSync(join(root, "refs"), { recursive: true });
    writeFileSync(join(root, "refs", "shop.png"), "png");
    writeFileSync(join(root, rel), JSON.stringify(patternSpec()));
    assert.deepEqual(checkRecord(r, schema, { root }), []);
    const dir = join(root, ".playdreams", "var", "jen", "inspiration");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.json"), JSON.stringify(r));
    assert.equal(surfaceProblem(root, "art-direction"), null);
    writeFileSync(join(root, rel), JSON.stringify({ ...patternSpec(), hierarchy: ["only one"] }));
    assert.match(surfaceProblem(root, "art-direction"), /patternSpecs: .*hierarchy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unreadable pattern schema is a reported error, never a throw", () => {
  const root = makeTempDir("insp-noschema-");
  try {
    const rel = ".playdreams/var/jen/ui-patterns/shop.json";
    mkdirSync(join(root, ".playdreams", "var", "jen", "ui-patterns"), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(patternSpec()));
    const errors = checkRecord({ ...good(), patternSpecs: [rel] }, schema, {
      root,
      patternSchemaPath: join(root, "no-such-schema.json"),
    });
    assert.match(errors.join("\n"), /patternSpecs: cannot read the pattern schema/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a cited pattern spec outside the project root is rejected", () => {
  const parent = makeTempDir("insp-escape-");
  try {
    const root = join(parent, "game");
    mkdirSync(root, { recursive: true });
    mkdirSync(join(parent, "refs"), { recursive: true });
    writeFileSync(join(parent, "refs", "shop.png"), "png");
    writeFileSync(
      join(parent, "outside.json"),
      JSON.stringify({ ...patternSpec(), sources: [{ id: "u", path: "../refs/shop.png" }] }),
    );
    for (const cited of ["../outside.json", join(parent, "outside.json")]) {
      const errors = checkRecord({ ...good(), patternSpecs: [cited] }, schema, { root });
      assert.match(
        errors.join("\n"),
        /patternSpecs: ".*outside\.json" is outside the project root/,
      );
    }
    writeFileSync(join(root, "inside.json"), "{}");
    assert.doesNotMatch(
      checkRecord({ ...good(), patternSpecs: [join(root, "inside.json")] }, schema, {
        root,
      }).join("\n"),
      /outside the project root/,
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("newestRecord picks the latest record for a surface", () => {
  const dir = makeTempDir("insp-");
  try {
    writeFileSync(join(dir, "a.json"), JSON.stringify({ surface: "ui-concept" }));
    writeFileSync(join(dir, "b.json"), JSON.stringify({ surface: "art-direction" }));
    writeFileSync(join(dir, "c.json"), JSON.stringify({ surface: "art-direction" }));
    utimesSync(join(dir, "b.json"), new Date(1000), new Date(1000));
    assert.equal(newestRecord(dir, "art-direction"), join(dir, "c.json"));
    assert.equal(newestRecord(dir, "vfx-plan"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
