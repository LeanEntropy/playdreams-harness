// END TO END on a game-project fixture (never the dev repo): knowledge-tool misses become a gap the
// Stop scan offers, the user approves it, the draft gate blocks once, a stand-in subagent writes the
// draft, the installer validates, projects, nominates once and closes the gap, and the new project
// skill then covers the key so the next scan proposes nothing. Public functions only.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runSkillDraftGate } from "../hooks/skill-draft-gate.mjs";
import { lessonBanner, readCandidate } from "./lesson-events.mjs";
import { clearLeakCache } from "./lesson-leak.mjs";
import { onStopGapScan } from "./lib/skill-gap-scan.mjs";
import { draftPath } from "./lib/skill-offers.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "./paths.mjs";
import { checkDrift } from "./projection-build.mjs";
import { approveForDraft } from "./skill-author.mjs";
import { GENRE_INDEX, RECIPE_INDEX } from "./skill-gap-catalogue.mjs";
import { detect } from "./skill-gap-detect.mjs";
import { installDraft } from "./skill-install.mjs";

const NAME = "local-hex-grid-layout";
const draftText = (description) =>
  [
    "---",
    `name: ${NAME}`,
    `description: ${description}`,
    "---",
    "",
    "# Hex grid layout",
    "",
    "1. Store cells in axial coordinates (q, r).",
    "2. Convert to pixels with the pointy-top hex grid layout formula.",
    "",
  ].join("\n");
const VALID_DRAFT = draftText("Use when a board needs a hex grid layout with axial coordinates.");
const NO_TRIGGER_DRAFT = draftText("Hex grid layout helpers with axial coordinates.");

const write = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
/** One design-KB verdict row: the agent said `none` for the query. */
const miss = (session, day) =>
  JSON.stringify({
    ts: `2026-09-0${day}T01:00:00Z`,
    kind: "mcp",
    ctx: {},
    server: "pd-game-design-knowledge",
    tool: "get_genre_details",
    query: "hex grid layout",
    match: "none",
    session,
  });

/** A game project (not the dev repo) with the catalogue indexes present and three sessions of misses. */
function fixture() {
  const root = makeTempDir("pd-skill-e2e-");
  write(root, ".playdreams/config.json", "{}\n");
  write(root, RECIPE_INDEX, JSON.stringify({ entries: [] }));
  write(root, GENRE_INDEX, JSON.stringify({ fetchedAt: new Date().toISOString(), genres: [] }));
  write(root, TELEMETRY_LOG, `${[miss("s1", 1), miss("s2", 2), miss("s3", 3)].join("\n")}\n`);
  clearLeakCache();
  return root;
}

const insights = (root) => {
  const p = join(root, HARNESS_INSIGHTS);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};
const toolGaps = (root) => insights(root).filter((i) => i.category === "tool-gap");

/** Steps 1-4: scan, approve, and spend the one draft nudge. Returns the gap id. */
function approvedGap(root) {
  const scan = onStopGapScan({ session_id: "s3" }, { root });
  assert.equal(scan.proposed.length, 1, "one gap is proposed");
  const [id] = scan.proposed;
  approveForDraft(root, id, { by: "user", resolveTier: () => "opus" });
  return id;
}

test("a gap travels from telemetry misses to an installed, projected project skill", () => {
  const root = fixture();
  const scan = onStopGapScan({ session_id: "s3" }, { root });
  assert.equal(scan.proposed.length, 1);
  const [id] = scan.proposed;
  assert.match(scan.line, new RegExp(`\\[skills\\].*${id}`));
  assert.equal(readCandidate(root, id).status, "proposed");
  assert.equal(insights(root).length, 0, "detection files no insight");

  const offer = (lines) => lines.some((l) => l.startsWith("[skills]") && l.includes(id));
  assert.ok(offer(lessonBanner(root)), "the SessionStart banner offers it once");
  assert.ok(!offer(lessonBanner(root)), "and not again");

  const approved = approveForDraft(root, id, { by: "user", resolveTier: () => "opus" });
  assert.ok(existsSync(join(root, approved.briefPath)), "the brief is written");
  assert.equal(approved.target.name, NAME);

  const gate = runSkillDraftGate({ cwd: root, resolveTier: () => "opus" });
  assert.equal(gate.block, true);
  assert.equal(gate.gapId, id);
  assert.equal(runSkillDraftGate({ cwd: root }).block, false, "it blocks once");

  write(root, draftPath(id), VALID_DRAFT); // the drafting subagent's one write
  installDraft(root, id);

  const projected = readFileSync(join(root, `.claude/skills/${NAME}/SKILL.md`), "utf8").split(
    /\r?\n/,
  );
  assert.equal(projected[0], "---", "frontmatter on line 1");
  const close = projected.indexOf("---", 1);
  assert.ok(close > 0);
  assert.match(projected.slice(close + 1).join("\n"), /GENERATED/, "the marker follows it");
  assert.deepEqual(checkDrift(root), []);
  assert.equal(readCandidate(root, id).status, "closed");
  assert.equal(toolGaps(root).length, 1, "exactly one nomination insight");

  appendFileSync(join(root, TELEMETRY_LOG), `${miss("s4", 4)}\n`);
  assert.deepEqual(onStopGapScan({ session_id: "s4" }, { root }).proposed, []);
  assert.ok(
    detect(root).suppressed.some(
      (s) => s.reason === `covered-by skill:.playdreams/project-skills/${NAME}/SKILL.md`,
    ),
    "the installed skill now covers the key",
  );
});

test("a draft without a trigger is refused, and the spent nudge does not block again", () => {
  const root = fixture();
  const id = approvedGap(root);
  assert.equal(runSkillDraftGate({ cwd: root, resolveTier: () => "opus" }).block, true);
  write(root, draftPath(id), NO_TRIGGER_DRAFT);
  assert.throws(() => installDraft(root, id), /trigger/);
  assert.equal(readCandidate(root, id).status, "accepted-open");
  assert.equal(runSkillDraftGate({ cwd: root }).block, false);
});

test("an install interrupted at the nomination resumes to one insight and a closed gap", () => {
  const root = fixture();
  const id = approvedGap(root);
  write(root, draftPath(id), VALID_DRAFT);
  assert.throws(() =>
    installDraft(root, id, {
      append: () => {
        throw new Error("insight log unavailable");
      },
    }),
  );
  installDraft(root, id);
  assert.equal(readCandidate(root, id).status, "closed");
  assert.equal(toolGaps(root).length, 1);
  assert.equal(existsSync(dirname(join(root, draftPath(id)))), false, "the staging dir is gone");
});
