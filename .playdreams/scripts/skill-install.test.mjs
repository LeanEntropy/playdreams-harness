// skill-install: a validated draft becomes a project skill, is projected, nominated once and closes
// its gap; every failure leaves either nothing changed or a checkpoint a retry completes from.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readCandidate, writeCandidate } from "./lesson-events.mjs";
import { clearLeakCache } from "./lesson-leak.mjs";
import { draftPath } from "./lib/skill-offers.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS } from "./paths.mjs";
import { build } from "./projection-build.mjs";
import { addGapCandidate } from "./skill-gap.mjs";
import { installDraft, restoreDir, snapshotDir } from "./skill-install.mjs";

const VALID_DRAFT = [
  "---",
  "name: local-hex-grid",
  "description: Use when a board needs a hex grid layout with axial coordinates.",
  "---",
  "",
  "# Hex grid layout",
  "",
  "1. Store cells in axial coordinates (q, r).",
  "2. Convert to pixels with the pointy-top hex grid layout formula.",
  "",
].join("\n");

const write = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

function acceptedGapWithDraft(id, draft, { projectName } = {}) {
  const root = makeTempDir("pd-skill-install-");
  write(root, ".playdreams/config.json", "{}\n");
  if (projectName)
    write(
      root,
      ".playdreams/var/state/scope-state.json",
      JSON.stringify({ project: { name: projectName } }),
    );
  const past = () => "2026-01-01T00:00:00.000Z";
  const { candidate } = addGapCandidate(
    root,
    {
      role: "civi",
      proposedName: "hex-grid",
      queryKey: "grid hex",
      evidence: ['mcp pd-game-design-knowledge/get_genre_details none query="hex grid"'],
      sessions: ["s1", "s2", "s3"],
    },
    { id, now: past },
  );
  writeCandidate(root, { ...candidate, status: "accepted-open", acceptedAt: past() });
  write(root, draftPath(id), draft);
  clearLeakCache();
  return root;
}

const setGap = (root, id, fields) =>
  writeCandidate(root, { ...readCandidate(root, id), ...fields });

const insightsOf = (root) => {
  const p = join(root, HARNESS_INSIGHTS);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};

test("a valid draft installs, projects, closes the gap and nominates once", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  const r = installDraft(root, "G-1");
  assert.equal(r.installed, ".playdreams/project-skills/local-hex-grid/SKILL.md");
  assert.ok(existsSync(join(root, ".claude/skills/local-hex-grid/SKILL.md")));
  assert.equal(readCandidate(root, "G-1").status, "closed");
  assert.equal(existsSync(join(root, draftPath("G-1"))), false);
  assert.equal(insightsOf(root).filter((i) => i.category === "tool-gap").length, 1);
});

test("an invalid draft is refused and nothing is written", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT.replace("Use when", "For"));
  assert.throws(() => installDraft(root, "G-1"), /trigger/);
  assert.equal(existsSync(join(root, ".playdreams/project-skills/local-hex-grid")), false);
  assert.equal(readCandidate(root, "G-1").status, "accepted-open");
});

test("an existing target or a same-named skill is never overwritten", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  const t = join(root, ".playdreams/project-skills/local-hex-grid/SKILL.md");
  mkdirSync(dirname(t), { recursive: true });
  writeFileSync(t, "keep");
  assert.throws(() => installDraft(root, "G-1"), /exists/);
  assert.equal(readFileSync(t, "utf8"), "keep");
});

test("a CRLF draft installs with LF and frontmatter on line 1", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT.replaceAll("\n", "\r\n"));
  installDraft(root, "G-1");
  const out = readFileSync(join(root, ".claude/skills/local-hex-grid/SKILL.md"), "utf8");
  assert.ok(out.startsWith("---\n"));
});

for (const mode of ["returns failure", "throws"]) {
  test(`a projection that writes output and then ${mode} restores both trees`, () => {
    const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
    const keep = join(root, ".claude/skills/local-hex-grid/notes.md");
    mkdirSync(dirname(keep), { recursive: true });
    writeFileSync(keep, "pre-existing");
    const project = (r) => {
      build({ root: r, models: {} });
      assert.ok(
        existsSync(join(r, ".claude/skills/local-hex-grid/SKILL.md")),
        "output was written",
      );
      if (mode === "throws") throw new Error("drift");
      return { ok: false, output: "drift" };
    };
    assert.throws(() => installDraft(root, "G-1", { project }), /drift/);
    assert.equal(existsSync(join(root, ".playdreams/project-skills/local-hex-grid")), false);
    assert.equal(existsSync(join(root, ".claude/skills/local-hex-grid/SKILL.md")), false);
    assert.equal(readFileSync(keep, "utf8"), "pre-existing");
    const c = readCandidate(root, "G-1");
    assert.equal(c.status, "accepted-open");
    assert.equal(c.installed, undefined);
    assert.ok(existsSync(join(root, draftPath("G-1"))), "the draft is kept for a retry");
  });
}

test("an insight log failure leaves a checkpoint; the retry completes with one insight", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  const append = () => {
    throw new Error("EACCES");
  };
  assert.throws(() => installDraft(root, "G-1", { append }), /EACCES/);
  const c = readCandidate(root, "G-1");
  assert.equal(c.status, "accepted-open");
  assert.equal(c.installed.path, ".playdreams/project-skills/local-hex-grid/SKILL.md");
  assert.equal(insightsOf(root).length, 0);
  assert.ok(existsSync(join(root, draftPath("G-1"))), "staging survives until completion");
  const r = installDraft(root, "G-1");
  assert.equal(r.resumed, true);
  assert.equal(readCandidate(root, "G-1").status, "closed");
  assert.equal(insightsOf(root).filter((i) => i.category === "tool-gap").length, 1);
  assert.equal(existsSync(join(root, draftPath("G-1"))), false);
});

test("a crash between the insight append and the fingerprint record yields one insight", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  const write = (r, next, opts) => {
    if (next.nominated) throw new Error("killed");
    return writeCandidate(r, next, opts);
  };
  assert.throws(() => installDraft(root, "G-1", { write }), /killed/);
  assert.equal(insightsOf(root).length, 1);
  installDraft(root, "G-1");
  assert.equal(insightsOf(root).filter((i) => i.category === "tool-gap").length, 1);
  assert.ok(readCandidate(root, "G-1").nominated);
});

test("a resumed install refuses a canonical skill edited since the checkpoint", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  assert.throws(() =>
    installDraft(root, "G-1", {
      append: () => {
        throw new Error("EACCES");
      },
    }),
  );
  writeFileSync(join(root, ".playdreams/project-skills/local-hex-grid/SKILL.md"), "edited");
  assert.throws(() => installDraft(root, "G-1"), /changed since install/);
});

test("a retry on a closed gap is a no-op", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT);
  installDraft(root, "G-1");
  assert.equal(installDraft(root, "G-1").noop, true);
  assert.equal(insightsOf(root).length, 1);
});

test("name, key and description naming project content are each withheld", () => {
  const root = acceptedGapWithDraft("G-1", VALID_DRAFT, { projectName: "hexfall" });
  setGap(root, "G-1", {
    queryKey: "hexfall grid layout",
    proposedName: "hexfall-grid-layout",
    destination: ".playdreams/project-skills/local-hex-grid",
  });
  installDraft(root, "G-1");
  const i = insightsOf(root).find((x) => x.category === "tool-gap");
  assert.doesNotMatch(`${i.observation} ${i.suggestion}`, /hexfall/);
  assert.match(i.observation, /sha1:[0-9a-f]{12}/);
});

test("a snapshot restores changed bytes, removes added files and drops a new dir", () => {
  const root = makeTempDir("pd-skill-snap-");
  write(root, "a/x.md", "one");
  const had = snapshotDir(root, "a");
  const none = snapshotDir(root, "b");
  write(root, "a/x.md", "two");
  write(root, "a/sub/y.md", "added");
  write(root, "b/z.md", "new");
  restoreDir(root, had);
  restoreDir(root, none);
  assert.equal(readFileSync(join(root, "a/x.md"), "utf8"), "one");
  assert.equal(existsSync(join(root, "a/sub/y.md")), false);
  assert.equal(existsSync(join(root, "b")), false);
});
