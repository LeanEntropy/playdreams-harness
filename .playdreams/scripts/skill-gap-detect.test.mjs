// The detector: one key per question however it is phrased, a ROLE-CONDITIONAL threshold (a code
// gap needs a hand-authored session, a knowledge gap a third session), suppression against the
// catalogue as it is NOW — which FAILS CLOSED when an index cannot be read — and role mapping.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gapRoleFor } from "./lesson-routes.mjs";
import { markAsDevRepo } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { addGapCandidate, gapCandidates } from "./skill-gap.mjs";
import { GENRE_INDEX, RECIPE_INDEX } from "./skill-gap-catalogue.mjs";
import {
  authoredSessions,
  collectGroups,
  detect,
  fieldsFor,
  MIN_SESSIONS,
  MIN_SESSIONS_KNOWLEDGE,
  PARTIALS_AS_MISS,
  propose,
  qualifies,
  runCli,
} from "./skill-gap-detect.mjs";
import { queryKey, slugFor } from "./skill-gap-keys.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";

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
const vrow = (match, session, ts, over = {}) => ({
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
const KB = { server: "pd-gdk", tool: "get_genre_details" };

const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** Both catalogue indexes present and empty — the detector can consult them and finds nothing. */
function withIndexes(root) {
  write(root, RECIPE_INDEX, JSON.stringify({ entries: [] }));
  write(
    root,
    GENRE_INDEX,
    JSON.stringify({
      contentVersion: "v1",
      fetchedAt: new Date().toISOString(),
      genres: [],
      ids: [],
    }),
  );
  return root;
}
const groupOf = (rows) => [...collectGroups(rows).values()][0];

test("the query key groups the same question asked three ways", () => {
  const k = queryKey("hex grid layout");
  assert.equal(queryKey("layout for the hex grid"), k);
  assert.equal(queryKey("the hex-grid layout"), k);
  assert.equal(k, "grid hex layout", "sorted token set, composites dropped");
  assert.notEqual(queryKey("bullet pattern emitter"), k);
  assert.equal(queryKey("the and of"), "", "stopwords alone key nothing");
  assert.equal(slugFor("a hex grid layout, please"), "hex-grid-layout");
});

test("a CODE gap needs misses in 2 sessions AND a hand-authored session — misses alone never propose", () => {
  const one = [
    call("hex grid layout", false, "s1", "2026-09-01T01:00:00Z"),
    call("hex-grid layout", false, "s1", "2026-09-01T02:00:00Z"),
    call("layout for the hex grid", false, "s1", "2026-09-01T03:00:00Z"),
  ];
  const g1 = groupOf(one);
  assert.equal(g1.misses, 3, "three phrasings, one group");
  assert.equal(g1.sessions.size, 1);
  const a1 = authoredSessions([authored("s1", "2026-09-01T04:00:00Z")]);
  assert.equal(qualifies(g1, a1), false, `one session is below MIN_SESSIONS=${MIN_SESSIONS}`);
  const two = [...one, call("hex grid layout", false, "s2", "2026-09-02T01:00:00Z")];
  assert.equal(
    qualifies(groupOf(two), new Map()),
    false,
    "two sessions of misses, nothing authored",
  );
  assert.equal(
    qualifies(groupOf(two), authoredSessions([authored("s9", "2026-09-02T02:00:00Z")])),
    false,
    "an authored session that is not one of the missing sessions does not corroborate",
  );
  assert.equal(
    qualifies(groupOf(two), authoredSessions([authored("s2", "2026-09-02T02:00:00Z")])),
    true,
  );
});

test("a KNOWLEDGE gap (design/art/growth/doctrine) has no authored corroborator — it needs a third session", () => {
  const rows = (n) =>
    Array.from({ length: n }, (_, i) =>
      call("dopamine loop pacing", false, `s${i + 1}`, `2026-09-0${i + 1}T01:00:00Z`, KB),
    );
  assert.equal(MIN_SESSIONS_KNOWLEDGE, 3);
  assert.equal(qualifies(groupOf(rows(2))), false, "two sessions is not yet a knowledge gap");
  assert.equal(
    qualifies(groupOf(rows(2)), authoredSessions([authored("s1", "2026-09-01T02:00:00Z")])),
    false,
    "hand-authored game code says nothing about a design-KB miss",
  );
  assert.equal(qualifies(groupOf(rows(3))), true);
});

test("repeated partials count as a miss, one partial does not", () => {
  // Each partial is the judgment on a call that just ran in that same session; the verdict row
  // carries no query of its own and inherits that call's key.
  const rows = (n) => {
    const out = [authored("s1", "2026-09-01T00:30:00Z")];
    for (let i = 0; i < n; i++) {
      const session = i % 2 ? "s2" : "s1";
      out.push(call("hex grid layout", true, session, `2026-09-0${i + 1}T01:00:00Z`));
      out.push(vrow("partial", session, `2026-09-0${i + 1}T02:00:00Z`));
    }
    return out;
  };
  const few = rows(PARTIALS_AS_MISS - 1);
  assert.equal(groupOf(few).misses, 0);
  assert.equal(qualifies(groupOf(few), authoredSessions(few)), false);
  const many = rows(PARTIALS_AS_MISS);
  assert.equal(groupOf(many).partials, PARTIALS_AS_MISS);
  assert.equal(qualifies(groupOf(many), authoredSessions(many)), true);
});

test("a keyless verdict row with no preceding call is dropped, not keyed on nothing", () => {
  assert.equal(collectGroups([vrow("none", "s1", "2026-09-01T01:00:00Z")]).size, 0);
  const g = collectGroups([
    call("hex grid layout", false, "s1", "2026-09-01T01:00:00Z"),
    vrow("none", "s2", "2026-09-02T01:00:00Z"),
  ]);
  assert.equal([...g.values()][0].sessions.size, 1);
});

test("the role comes from the server, and a store/growth tool overrides it", () => {
  assert.equal(gapRoleFor("godot-game-engineering", "search_recipes"), "architect");
  assert.equal(gapRoleFor("game-design-knowledge", "get_genre_details"), "civi");
  assert.equal(gapRoleFor("asset-bank", "search_assets"), "jen");
  assert.equal(gapRoleFor("asset-bank", "search_store_listings"), "dani", "the tool subject wins");
  assert.equal(gapRoleFor("some-new-server", "whatever"), "harness");
  const g = groupOf([
    call("hex grid layout", false, "s1", "2026-09-01T01:00:00Z", KB),
    call("hex grid layout", false, "s2", "2026-09-02T01:00:00Z", KB),
  ]);
  assert.equal(fieldsFor(g, new Map()).role, "civi");
});

test("only KNOWLEDGE-returning tools are in scope — an asset search is content, not a skill gap", () => {
  const rows = [
    call("cozy wood tiles", false, "s1", "2026-09-01T01:00:00Z", {
      server: "asset-bank",
      tool: "search_assets",
    }),
    call("cozy wood tiles", false, "s2", "2026-09-02T01:00:00Z", {
      server: "asset-bank",
      tool: "search_assets",
    }),
  ];
  assert.equal(collectGroups(rows).size, 0);
});

test("hand-authored game code in one of the sessions rides along as evidence", () => {
  const root = makeTempDir("pd-skill-gap-authored-");
  const events = [
    call("bullet pattern emitter", false, "s1", "2026-09-01T01:00:00Z"),
    call("bullet pattern emitter", false, "s2", "2026-09-02T01:00:00Z"),
    authored("s2", "2026-09-02T02:00:00Z", "Game/scripts/bullets.gd"),
  ];
  const [p] = detect(root, { events, catalogue: [] }).proposals;
  assert.equal(p.fields.authoredFromScratch, true);
  assert.equal(p.fields.proposedName, "bullet-pattern-emitter");
  assert.equal(p.fields.role, "architect");
  assert.deepEqual(p.fields.sessions, ["s1", "s2"]);
  assert.ok(p.fields.evidence.some((e) => e.includes("authored Game/scripts/bullets.gd")));
  assert.ok(p.fields.evidence.every((e) => typeof e === "string"));
});

test("one open candidate per key; a rejected key returns only on newer evidence", async () => {
  const root = makeTempDir("pd-skill-gap-idem-");
  const events = [
    call("bullet pattern emitter", false, "s1", "2026-09-01T01:00:00Z"),
    call("bullet pattern emitter", false, "s2", "2026-09-02T01:00:00Z"),
    authored("s1", "2026-09-01T02:00:00Z"),
  ];
  const first = detect(root, { events, catalogue: [] });
  propose(root, first, { now: NOW, id: "G-1" });
  assert.equal(gapCandidates(root).length, 1);
  const second = detect(root, { events, catalogue: [] });
  assert.deepEqual(second.proposals, []);
  assert.match(second.suppressed[0].reason, /already open as G-1 \(proposed\)/);

  const { reject } = await import("./lesson-apply.mjs");
  reject(root, "G-1", { by: "user", reason: "no", now: () => "2026-09-03T00:00:00.000Z" });
  const third = detect(root, { events, catalogue: [] });
  assert.deepEqual(third.proposals, []);
  assert.match(third.suppressed[0].reason, /rejected as G-1 .* no newer evidence/);

  const fourth = detect(root, {
    events: [...events, call("bullet pattern emitter", false, "s3", "2026-09-04T01:00:00Z")],
    catalogue: [],
  });
  assert.equal(fourth.proposals.length, 1);
});

test("the CLI reports, proposes, and answers in the verdict contract", async () => {
  const root = withIndexes(makeTempDir("pd-skill-gap-cli-"));
  markAsDevRepo(root); // the dev repo proposes candidates; a project routes them (lesson-no-question)
  const empty = runCli(["--report"], root);
  assert.equal(empty.verdict.status, "unverifiable", "no rows is never a pass");
  assert.match(empty.verdict.reason, /no knowledge-tool rows/);

  const { TELEMETRY_LOG } = await import("./paths.mjs");
  write(
    root,
    TELEMETRY_LOG,
    `${[
      call("bullet pattern emitter", false, "s1", "2026-09-01T01:00:00Z"),
      call("bullet pattern emitter", false, "s2", "2026-09-02T01:00:00Z"),
      authored("s2", "2026-09-02T02:00:00Z"),
    ]
      .map((e) => JSON.stringify(e))
      .join("\n")}\n`,
  );
  const report = runCli(["--report"], root);
  assert.equal(report.verdict.status, "pass");
  assert.match(report.text, /would propose \(1\)/);
  assert.match(report.text, /bullet-pattern-emitter {2}\[architect\]/);
  assert.equal(gapCandidates(root).length, 0, "--report writes no candidate");

  const emitted = runCli(["--propose"], root);
  assert.equal(gapCandidates(root).length, 1);
  assert.match(emitted.text, /\[skill-gap\] proposed G-/);
  assert.match(emitted.text, /skill-author\.mjs approve G-.* --by architect/);
});

test("in a project --propose keeps the gap for the user to approve and files no insight", async () => {
  const root = withIndexes(makeTempDir("pd-skill-gap-project-"));
  const { HARNESS_INSIGHTS, TELEMETRY_LOG } = await import("./paths.mjs");
  write(
    root,
    TELEMETRY_LOG,
    `${[
      call("bullet pattern emitter", false, "s1", "2026-09-01T01:00:00Z"),
      call("bullet pattern emitter", false, "s2", "2026-09-02T01:00:00Z"),
      authored("s2", "2026-09-02T02:00:00Z"),
    ]
      .map((e) => JSON.stringify(e))
      .join("\n")}\n`,
  );
  const emitted = runCli(["--propose"], root);
  const [gap] = gapCandidates(root);
  assert.equal(gap.status, "proposed");
  assert.equal(gap.destination, ".playdreams/project-skills/local-bullet-pattern-emitter");
  assert.match(emitted.text, /skill-author\.mjs approve G-.* --by user/);
  assert.equal(existsSync(join(root, HARNESS_INSIGHTS)), false, "no insight is appended");
});

test("addGapCandidate refuses a candidate with no key, name or evidence", () => {
  const root = makeTempDir("pd-skill-gap-refuse-");
  const ok = { proposedName: "x", queryKey: "x", evidence: ["row"] };
  assert.throws(() => addGapCandidate(root, { ...ok, proposedName: "" }), /proposedName/);
  assert.throws(() => addGapCandidate(root, { ...ok, queryKey: "" }), /queryKey/);
  assert.throws(() => addGapCandidate(root, { ...ok, evidence: [] }), /evidence/);
});

test("a gap on either name routes to Civi", () => {
  assert.equal(gapRoleFor("pd-gdk", "get_genre_details"), "civi");
  assert.equal(gapRoleFor("game_design_knowledge", "x"), "civi");
  assert.equal(gapRoleFor("plugin_figma_figma", "get_code"), "jen", "keys are canonical names");
});
