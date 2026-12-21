// @policy-test
// Skill-target drift guard: an instruction to invoke a GDS workflow "via the Skill
// tool" is only executable if a skill of that name is actually registered, and a
// wrapper skill is only useful if the vendored workflow it points at exists.
//
// Both halves have been wrong in this repo at the same time: doctrine and persona
// prose named four `gds-*` workflows as Skill targets with no wrapper registered for
// any of them, so the instruction was unexecutable as literally written — reachable
// only by an agent guessing that it should Read the `_bmad` SKILL.md directly. This
// asserts the property instead of restating the rule in prose.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CANONICAL_SKILLS = path.join(REPO_ROOT, ".playdreams", "skills");

// Prose surfaces that instruct an agent. `_bmad/` is vendored (it describes its own
// workflows, not our Skill registry) and harness-dev/ is design history, not instruction.
const PROSE_ROOTS = [
  path.join(REPO_ROOT, ".playdreams"),
  path.join(REPO_ROOT, ".claude", "commands"),
];

// Gitignored runtime state, never instruction: a Codex review snapshot under var/cache copies prose.
const VAR_DIR = path.join(REPO_ROOT, ".playdreams", "var");

function walkMarkdown(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === ".git" || name === "_bmad") continue;
    const abs = path.join(dir, name);
    if (abs === VAR_DIR) continue;
    if (statSync(abs).isDirectory()) walkMarkdown(abs, out);
    else if (name.endsWith(".md")) out.push(abs);
  }
  return out;
}

// Registered = a canonical skill directory with a SKILL.md. `.claude/skills/` is the
// GENERATED projection of exactly this, so checking the canonical layer is checking both.
function registeredSkills() {
  return new Set(
    readdirSync(CANONICAL_SKILLS).filter((n) =>
      existsSync(path.join(CANONICAL_SKILLS, n, "SKILL.md")),
    ),
  );
}

// A `gds-*` name that prose presents as a Skill target but that is registered under a
// DIFFERENT skill name. Each entry is a prose defect to fix at the source, not a
// legitimate pattern — the prose should name the skill, not the underlying workflow.
// Remove an entry once its prose is corrected; do not add one to silence a real miss.
const PROSE_NAMES_THE_WORKFLOW_NOT_THE_SKILL = new Map([
  // .playdreams/personas/civi/agent.md lists `gds-brainstorm-game` (the _bmad workflow)
  // among "GDS workflows via Skill"; the registered wrapper is named `brainstorm`.
  ["gds-brainstorm-game", "brainstorm"],
]);

// Every `gds-*` token on a line that also mentions the Skill tool. Deliberately a
// same-line proximity rule: it is what makes the check cheap and stable, and it
// matches how these instructions are actually written ("GDS workflows via Skill — a, b, c").
export function skillTargetsInProse(files, readFile = (f) => readFileSync(f, "utf8")) {
  const found = new Map(); // name -> first "file:line"
  for (const file of files) {
    const lines = readFile(file).split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!/\bSkill\b/.test(line)) return;
      for (const m of line.matchAll(/gds-[a-z0-9-]+/g)) {
        if (!found.has(m[0]))
          found.set(m[0], `${path.relative(REPO_ROOT, file).replaceAll("\\", "/")}:${i + 1}`);
      }
    });
  }
  return found;
}

test("every GDS workflow named as a Skill target resolves to a registered skill", () => {
  const registered = registeredSkills();
  const targets = skillTargetsInProse(PROSE_ROOTS.flatMap((r) => walkMarkdown(r)));
  assert.ok(targets.size > 0, "found no Skill targets at all — the prose scan is broken");

  const unresolved = [];
  for (const [name, where] of targets) {
    if (registered.has(name)) continue;
    const alias = PROSE_NAMES_THE_WORKFLOW_NOT_THE_SKILL.get(name);
    if (alias && registered.has(alias)) continue;
    unresolved.push(`${name} (${where})`);
  }
  assert.deepEqual(
    unresolved,
    [],
    `prose instructs invoking these via the Skill tool but no skill of that name is registered — ` +
      `add a wrapper under .playdreams/skills/<name>/SKILL.md, or correct the prose: ${unresolved.join(", ")}`,
  );
});

test("every _bmad workflow a skill points at actually exists", () => {
  const dangling = [];
  for (const name of registeredSkills()) {
    const file = path.join(CANONICAL_SKILLS, name, "SKILL.md");
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/_bmad\/[\w./-]*?SKILL\.md/g)) {
      if (!existsSync(path.join(REPO_ROOT, m[0]))) dangling.push(`${name} -> ${m[0]}`);
    }
  }
  assert.deepEqual(
    dangling,
    [],
    `wrapper skills point at _bmad workflows that do not exist (the same defect one level down): ${dangling.join(", ")}`,
  );
});

test("every _bmad persona a skill adopts actually exists", () => {
  const dangling = [];
  for (const name of registeredSkills()) {
    const src = readFileSync(path.join(CANONICAL_SKILLS, name, "SKILL.md"), "utf8");
    for (const m of src.matchAll(/_bmad\/gds\/agents\/[\w-]+\/SKILL\.md/g)) {
      if (!existsSync(path.join(REPO_ROOT, m[0]))) dangling.push(`${name} -> ${m[0]}`);
    }
  }
  assert.deepEqual(dangling, [], `skills adopt personas that do not exist: ${dangling.join(", ")}`);
});

test("the alias map carries no stale entry (its prose defect was fixed)", () => {
  const targets = skillTargetsInProse(PROSE_ROOTS.flatMap((r) => walkMarkdown(r)));
  const stale = [...PROSE_NAMES_THE_WORKFLOW_NOT_THE_SKILL.keys()].filter((n) => !targets.has(n));
  assert.deepEqual(
    stale,
    [],
    `prose no longer names these — drop them from PROSE_NAMES_THE_WORKFLOW_NOT_THE_SKILL: ${stale.join(", ")}`,
  );
});
