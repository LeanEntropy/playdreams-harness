// skill-nominate: an owner-run nomination sends a local skill's anonymised full text once, as an
// insight attachment; any residual leak, an oversized body or a truncated inventory sends nothing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeInsight } from "../harness-insights.mjs";
import { clearLeakCache } from "../lesson-leak.mjs";
import { HARNESS_INSIGHTS } from "../paths.mjs";
import { scrubBatch } from "./outbound-scrub.mjs";
import { NOMINATIONS, nominateSkill } from "./skill-nominate.mjs";
import { PROJECT_SKILLS_DIR } from "./skills.mjs";
import { anonymize } from "./telemetry-anonymize.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const write = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

function projectWithLocalSkill(name, text, { projectName, gameFiles = [] } = {}) {
  clearLeakCache();
  const root = makeTempDir("pd-skill-nominate-");
  write(
    root,
    ".playdreams/config.json",
    JSON.stringify(gameFiles.length ? { gameDir: "Game" } : {}),
  );
  if (projectName)
    write(
      root,
      ".playdreams/var/state/scope-state.json",
      JSON.stringify({ project: { name: projectName } }),
    );
  for (const f of gameFiles) write(root, `Game/${f}`, "");
  write(root, `${PROJECT_SKILLS_DIR}/${name}/SKILL.md`, text.replace("NAME", name));
  return root;
}
const BODY_NAMING = (...words) =>
  `---\nname: NAME\ndescription: Use when a board needs a grid layout.\n---\n# Grid\n\nLay out the cells. ${words.map((w) => `See ${w} here.`).join(" ")}\n`;
function editLocalSkill(root, name, body) {
  const p = join(root, PROJECT_SKILLS_DIR, name, "SKILL.md");
  const text = readFileSync(p, "utf8");
  writeFileSync(p, text.replace(/\n---\n[\s\S]*$/, `\n---\n${body}\n`));
}
const insightsOf = (root) => {
  const p = join(root, HARNESS_INSIGHTS);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};

test("project content is replaced and the anonymised body is sent once", () => {
  const root = projectWithLocalSkill(
    "local-hexfall-grid",
    BODY_NAMING("hexfall", "Game/scenes/board.tscn"),
    {
      projectName: "hexfall",
      gameFiles: ["scenes/board.tscn"],
    },
  );
  const r = nominateSkill(root, "local-hexfall-grid");
  assert.equal(r.status, "sent");
  const [i] = insightsOf(root);
  assert.equal(i.attachment.kind, "skill-nomination");
  // The content fields; `project`/`projectIdentity` are the origin tag every insight carries.
  const { observation, suggestion, attachment } = i;
  assert.doesNotMatch(
    JSON.stringify({ observation, suggestion, attachment }),
    /hexfall|board\.tscn|Game\//i,
  );
  assert.equal(i.attachment.sha256, sha256(i.attachment.body));
  assert.match(
    i.attachment.name,
    /^nominated-[0-9a-f]{8}$/,
    "a slug naming the project is replaced",
  );
  assert.equal(
    i.observation,
    `skill nomination ${i.attachment.name} sha256:${i.attachment.sha256.slice(0, 12)}`,
  );
  assert.equal(i.category, "tool-gap");
  assert.equal(i.scope, "any-project");
  const [row] = readFileSync(join(root, NOMINATIONS), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    [row.local, row.name, row.sha256, row.fingerprint],
    ["local-hexfall-grid", r.name, r.sha256, r.fingerprint],
  );
});

test("a body that still leaks after anonymising is refused and nothing is sent", () => {
  const root = projectWithLocalSkill("local-grid", BODY_NAMING("hexfall"), {
    projectName: "hexfall",
  });
  const leaky = { anonymize: (t) => ({ text: t, replaced: {} }) };
  assert.throws(
    () => nominateSkill(root, "local-grid", leaky),
    /body names project content \(project\)/,
  );
  assert.equal(insightsOf(root).length, 0);
  assert.equal(existsSync(join(root, NOMINATIONS)), false);
});

test("the refusal names the field and the kind, never the token", () => {
  const root = projectWithLocalSkill("local-grid", BODY_NAMING("hexfall"), {
    projectName: "hexfall",
  });
  assert.throws(
    () => nominateSkill(root, "local-grid", { anonymize: (t) => ({ text: t, replaced: {} }) }),
    (e) => !/hexfall/i.test(e.message),
  );
});

test("re-nominating unchanged content is a no-op; changed content sends again", () => {
  const root = projectWithLocalSkill(
    "local-grid",
    "---\nname: local-grid\ndescription: Use when x.\n---\nBody.\n",
  );
  assert.equal(nominateSkill(root, "local-grid").status, "sent");
  assert.equal(nominateSkill(root, "local-grid").status, "unchanged");
  assert.equal(insightsOf(root).length, 1);
  editLocalSkill(root, "local-grid", "Body, revised.");
  assert.equal(nominateSkill(root, "local-grid").status, "sent");
  assert.equal(insightsOf(root).length, 2);
});

test("an oversized body and a truncated inventory are refused", () => {
  const big = projectWithLocalSkill(
    "local-big",
    `---\nname: local-big\ndescription: Use when x.\n---\n${"word ".repeat(4000)}`,
  );
  assert.throws(() => nominateSkill(big, "local-big"), /16384/);
  const trunc = projectWithLocalSkill(
    "local-grid",
    "---\nname: local-grid\ndescription: Use when x.\n---\nBody.\n",
  );
  assert.throws(
    () =>
      nominateSkill(trunc, "local-grid", {
        inventory: { tokens: [], truncated: true, fileCount: 4000 },
      }),
    /unverifiable/,
  );
  assert.equal(insightsOf(big).length + insightsOf(trunc).length, 0);
});

test("only a local- project skill can be nominated", () => {
  const root = projectWithLocalSkill(
    "local-grid",
    "---\nname: local-grid\ndescription: Use when x.\n---\nBody.\n",
  );
  assert.throws(() => nominateSkill(root, "grid"), /local- project skill/);
});

test("the sync path (anonymize + scrubBatch) leaves the attachment byte-identical", () => {
  const root = projectWithLocalSkill(
    "local-grid",
    "---\nname: local-grid\ndescription: Use when x.\n---\nRun ./scripts/tool.mjs, then read C:\\Users\\me\\notes.md and mail a@b.io.\n",
  );
  nominateSkill(root, "local-grid");
  const [i] = insightsOf(root);
  const sent = scrubBatch({ insights: [anonymize(i)] }).payload.insights[0];
  assert.deepEqual(sent.attachment, i.attachment);
  assert.equal(sha256(sent.attachment.body), i.attachment.sha256);
});

test("makeInsight refuses an attachment whose sha256 does not match its body", () => {
  const attachment = {
    kind: "skill-nomination",
    name: "grid",
    body: "x",
    bytes: 1,
    sha256: "0".repeat(64),
  };
  assert.throws(
    () => makeInsight({ category: "tool-gap", observation: "o", attachment }),
    /sha256/,
  );
});

test("makeInsight keeps a valid attachment and refuses a bad kind, name or byte count", () => {
  const ok = { kind: "skill-nomination", name: "grid", body: "é", bytes: 2, sha256: sha256("é") };
  assert.deepEqual(
    makeInsight({ category: "tool-gap", observation: "o", attachment: ok }).attachment,
    ok,
  );
  assert.equal("attachment" in makeInsight({ category: "tool-gap", observation: "o" }), false);
  for (const bad of [{ kind: "other" }, { name: "Bad Name" }, { bytes: 1 }])
    assert.throws(() =>
      makeInsight({ category: "tool-gap", observation: "o", attachment: { ...ok, ...bad } }),
    );
});
