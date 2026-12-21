// THE LIVE CATALOGUE: a recipe or a local skill (by what it SAYS it is) suppresses a proposal
// with its id named — and a missing or unreadable index FAILS CLOSED: nothing proposed, unverifiable.
// The detector's thresholds are in skill-gap-detect.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { gapCandidates } from "./skill-gap.mjs";
import {
  coveredBy,
  GENRE_INDEX,
  liveCatalogue,
  loadCatalogue,
  RECIPE_INDEX,
} from "./skill-gap-catalogue.mjs";
import { collectGroups, detect, renderReport, runCli } from "./skill-gap-detect.mjs";

const _NOW = () => "2026-09-03T12:00:00.000Z";

/** One knowledge-tool call row as log-mcp.mjs writes it. */
const call = (query, hit, session, ts, over = {}) => ({
  ts,
  kind: "mcp",
  ctx: {},
  server: "godot-game-engineering",
  tool: "search_recipes",
  ok: true,
  session,
  query,
  hit,
  resultCount: hit ? 1 : 0,
  ...over,
});
/** One agent- or hook-declared verdict row. */
const _vrow = (match, session, ts, over = {}) => ({
  ts,
  kind: "mcp",
  ctx: {},
  server: "godot-game-engineering",
  tool: "search_recipes",
  match,
  session,
  ...over,
});
/** A game-code file written by hand in `session` — the architect route's corroborator. */
const authored = (session, ts, path = "Game/scripts/thing.gd") => ({
  ts,
  kind: "knowledge",
  event: "authored",
  path,
  docKind: "game-code",
  session,
});
const _KB = { server: "game-design-knowledge", tool: "get_genre_details" };

const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** Both catalogue indexes present and empty — the detector can consult them and finds nothing. */
function withIndexes(root) {
  write(root, RECIPE_INDEX, JSON.stringify({ entries: [] }));
  write(root, GENRE_INDEX, catalogueJson([]));
  return root;
}
/** A pd-gdk catalogue cache (gdk-cache.mjs's shape), fetched `ageMs` ago. */
const catalogueJson = (genres, ageMs = 0) =>
  JSON.stringify({
    contentVersion: "v1",
    fetchedAt: new Date(Date.now() - ageMs).toISOString(),
    genres,
    ids: genres.map((g) => g.id),
  });

test("genres come from the pd-gdk catalogue cache", () => {
  assert.equal(GENRE_INDEX, ".playdreams/.cache/pd-gdk/catalogue.json");
  const root = withIndexes(makeTempDir("pd-skill-gap-gdk-"));
  const genre = { id: "casual/puzzle/hex-merge", name: "Hex Merge", tags: ["hex", "merge"] };
  write(root, GENRE_INDEX, catalogueJson([genre]));
  const fresh = loadCatalogue(root);
  assert.deepEqual(fresh.unavailable, []);
  const hit = fresh.entries.find((e) => e.id === "genre:casual/puzzle/hex-merge");
  assert.ok(hit, "a genre:<id> entry");
  assert.equal(hit.source, GENRE_INDEX);
  assert.equal(hit.stale, undefined);
  assert.equal(coveredBy("hex merge", fresh.entries)?.id, "genre:casual/puzzle/hex-merge");

  write(root, GENRE_INDEX, catalogueJson([genre], 25 * 3600000));
  const old = loadCatalogue(root).entries.find((e) => e.id.startsWith("genre:"));
  assert.equal(old.stale, true, "a cache older than 24 h is used, labelled stale");

  const bare = makeTempDir("pd-skill-gap-gdk-none-");
  write(bare, RECIPE_INDEX, JSON.stringify({ entries: [] }));
  const { unavailable } = loadCatalogue(bare);
  assert.equal(unavailable.length, 1);
  assert.equal(unavailable[0].source, GENRE_INDEX);
  assert.match(unavailable[0].reason, /gdk-cache\.mjs refresh/);
});
const _groupOf = (rows) => [...collectGroups(rows).values()][0];

test("a live recipe suppresses the proposal, and its id is named", () => {
  const root = withIndexes(makeTempDir("pd-skill-gap-cat-"));
  write(
    root,
    RECIPE_INDEX,
    JSON.stringify({
      entries: [
        {
          id: "hex-grid-board",
          title: "Hex Grid Board",
          tags: ["hex", "grid", "layout"],
          description: "Lays out a hex grid.",
        },
      ],
    }),
  );
  const cat = liveCatalogue(root);
  assert.equal(coveredBy("grid hex layout", cat).id, "recipe:hex-grid-board");
  assert.equal(coveredBy("bullet pattern spawner", cat), null);
  const events = [
    call("hex grid layout", false, "s1", "2026-09-01T01:00:00Z"),
    call("hex grid layout", false, "s2", "2026-09-02T01:00:00Z"),
    authored("s2", "2026-09-02T02:00:00Z"),
  ];
  const r = detect(root, { events });
  assert.deepEqual(r.proposals, []);
  assert.deepEqual(r.suppressed, [
    { key: "grid hex layout", reason: "covered-by recipe:hex-grid-board" },
  ]);
  assert.match(renderReport(r), /suppressed: covered-by recipe:hex-grid-board/);
});

test("a local skill covers by what it SAYS it is (frontmatter name/description, title), not its path alone", () => {
  const root = withIndexes(makeTempDir("pd-skill-gap-local-"));
  write(
    root,
    ".playdreams/skills/board-tools/SKILL.md",
    "---\nname: board-tools\ndescription: Hex grid layout helpers for boards.\n---\n# Board tools\n",
  );
  const cat = liveCatalogue(root);
  const hit = coveredBy("grid hex layout", cat);
  assert.equal(hit?.id, "skill:.playdreams/skills/board-tools/SKILL.md");
  assert.equal(coveredBy("bullet pattern spawner", cat), null);
});

test("the catalogue FAILS CLOSED: a missing or unreadable index proposes nothing and is unverifiable", () => {
  const events = [
    call("bullet pattern spawner", false, "s1", "2026-09-01T01:00:00Z"),
    call("bullet pattern spawner", false, "s2", "2026-09-02T01:00:00Z"),
    authored("s2", "2026-09-02T02:00:00Z"),
  ];
  const bare = makeTempDir("pd-skill-gap-noindex-");
  const { unavailable } = loadCatalogue(bare);
  assert.deepEqual(
    unavailable.map((u) => [u.source, u.reason]),
    [
      [RECIPE_INDEX, "missing"],
      [
        GENRE_INDEX,
        "no pd-gdk catalogue cached (run: node .playdreams/scripts/gdk-cache.mjs refresh)",
      ],
    ],
  );
  const r = detect(bare, { events });
  assert.equal(r.qualified.length, 1, "the group DID meet the threshold");
  assert.deepEqual(r.proposals, []);
  assert.match(
    r.suppressed[0].reason,
    /^catalogue unavailable: .*_index\.json \(missing\); .*catalogue\.json \(no pd-gdk catalogue cached/,
  );
  assert.match(renderReport(r), /CATALOGUE UNAVAILABLE: .*_index\.json — missing/);

  const broken = withIndexes(makeTempDir("pd-skill-gap-badindex-"));
  write(broken, RECIPE_INDEX, "{ not json");
  assert.match(loadCatalogue(broken).unavailable[0].reason, /^unreadable/);
  write(broken, RECIPE_INDEX, JSON.stringify({ nope: true }));
  assert.equal(loadCatalogue(broken).unavailable[0].reason, "no entries array");

  const { TELEMETRY_LOG } = { TELEMETRY_LOG: ".playdreams/var/tracking/telemetry.jsonl" };
  write(bare, TELEMETRY_LOG, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  const report = runCli(["--report"], bare);
  assert.equal(report.verdict.status, "unverifiable");
  assert.match(report.verdict.reason, /catalogue unavailable/);
  const emitted = runCli(["--propose"], bare);
  assert.equal(emitted.verdict.status, "unverifiable");
  assert.match(emitted.text, /nothing proposed/);
  assert.equal(gapCandidates(bare).length, 0, "--propose emitted NOTHING");
});

test("a projected .claude/skills copy is not a second entry: coverage names the canonical file", () => {
  const root = withIndexes(makeTempDir("pd-skill-gap-proj-"));
  const text =
    "---\nname: local-hex-grid-layout\ndescription: Use when a board needs a hex grid layout.\n---\n# Hex grid\n";
  write(root, ".playdreams/project-skills/local-hex-grid-layout/SKILL.md", text);
  write(root, ".claude/skills/local-hex-grid-layout/SKILL.md", text);
  write(
    root,
    ".claude/skills/hand-made/SKILL.md",
    text.replace("local-hex-grid-layout", "hand-made"),
  );
  const ids = liveCatalogue(root).map((e) => e.id);
  assert.ok(ids.includes("skill:.playdreams/project-skills/local-hex-grid-layout/SKILL.md"));
  assert.ok(!ids.includes("skill:.claude/skills/local-hex-grid-layout/SKILL.md"));
  assert.ok(ids.includes("skill:.claude/skills/hand-made/SKILL.md"), "an unprojected one stays");
});
