// @policy-test
// The vendored BMAD GDS text (`_bmad/gds`, never edited) carries instructions that are wrong for this
// harness. Each is overridden in the harness wrapper that runs the workflow. These checks key off the
// vendored text itself, so an override can never go missing while the conflicting text still ships —
// and a refresh that drops the text drops the requirement with it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = path.join(ROOT, ".playdreams", "skills");
const rel = (abs) => path.relative(ROOT, abs).replaceAll("\\", "/");
const read = (abs) => readFileSync(abs, "utf8");

function walk(dir, ext, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, ext, out);
    else if (ext.test(name)) out.push(abs);
  }
  return out;
}

// Wrappers that load vendored content, with the _bmad dirs (workflow + persona) they load.
function wrappers() {
  return readdirSync(SKILLS)
    .filter((n) => n === "brainstorm" || n.startsWith("gds-"))
    .map((name) => ({ name, file: path.join(SKILLS, name, "SKILL.md") }))
    .filter(({ file }) => existsSync(file))
    .map((w) => {
      const text = read(w.file);
      const refs = [...text.matchAll(/_bmad\/gds\/[\w./-]+?\/SKILL\.md/g)].map((m) => m[0]);
      const dirs = [...new Set(refs)].map((r) => path.dirname(path.join(ROOT, r)));
      return { ...w, text, dirs: dirs.filter((d) => existsSync(d)) };
    })
    .filter((w) => w.dirs.length > 0);
}

const AP_TEXT = /Advanced Elicitation|Party Mode|bmad-advanced-elicitation|bmad-party-mode/;
const AP_OVERRIDE = "No [A] Advanced Elicitation or [P] Party Mode";

test("a wrapper whose vendored files offer [A]/[P] menus forbids them", () => {
  const ws = wrappers();
  assert.ok(ws.length >= 6, `wrapper discovery found ${ws.length}`);
  const missing = [];
  for (const w of ws) {
    const offers = w.dirs.some((d) =>
      walk(d, /\.(md|toml|yaml|csv)$/).some((f) => AP_TEXT.test(read(f))),
    );
    if (offers && !w.text.includes(AP_OVERRIDE)) missing.push(w.name);
  }
  assert.deepEqual(missing, [], `wrappers missing the "${AP_OVERRIDE}" constraint`);
});

test("gds-gdd overrides the checklist's concrete-numbers item (systems, not values)", () => {
  const checklist = path.join(
    ROOT,
    "_bmad/gds/workflows/2-design/gds-gdd/assets/gdd-validation-checklist.md",
  );
  if (!existsSync(checklist) || !/Q-2\. Measurability/.test(read(checklist))) return;
  const w = read(path.join(SKILLS, "gds-gdd", "SKILL.md"));
  assert.match(w, /Q-2 \(Measurability\)/, "gds-gdd must override checklist item Q-2");
  assert.match(w, /docs\/balancing\.csv/);
});

test("gds-gdd carries a brownfield Create branch that reuses gds-document-project", () => {
  const w = read(path.join(SKILLS, "gds-gdd", "SKILL.md"));
  const at = w.indexOf("## Create from existing code (brownfield)");
  assert.ok(at >= 0, "brownfield section missing");
  assert.match(w.slice(at), /gds-document-project/);
});

test("gds-game-architecture overrides step 3's third-party engine-MCP recommendation", () => {
  const step = path.join(
    ROOT,
    "_bmad/gds/workflows/3-technical/gds-game-architecture/steps/step-03-starter.md",
  );
  if (!existsSync(step) || !/Recommend Game Engine MCPs/.test(read(step))) return;
  const w = read(path.join(SKILLS, "gds-game-architecture", "SKILL.md"));
  assert.match(w, /Skip step 3's "Recommend Game Engine MCPs" section/);
});

// Main-session skills (frontmatter `mainSessionOnly: true`) are denied inside a subagent, so no
// command, persona or skill may tell an agent to run one in a fresh dispatch or subagent.
const DISPATCH =
  /\bfresh (dispatch|subagent)\b|\bdispatch(es|ed)? (civi|isolated|an isolated)\b|Task\(subagent_type/i;

test("no live surface sends a main-session skill to a dispatch or subagent", () => {
  const names = readdirSync(SKILLS).filter((n) => {
    const f = path.join(SKILLS, n, "SKILL.md");
    return existsSync(f) && /^mainSessionOnly:\s*true\s*$/m.test(read(f));
  });
  assert.ok(names.includes("gds-gdd"), `main-session skills: ${names}`);
  const mention = new RegExp(`\\b(${names.join("|")})\\b|\\bGDS workflow`, "i");
  const files = [
    ...walk(path.join(ROOT, ".claude", "commands"), /\.md$/),
    ...walk(path.join(ROOT, ".playdreams", "personas"), /\.md$/),
    ...walk(SKILLS, /^SKILL\.md$/),
    ...walk(path.join(ROOT, ".playdreams", "engines"), /\.md$/).filter((f) =>
      /[\\/](commands|personas)[\\/]/.test(f),
    ),
  ];
  const hits = [];
  for (const f of files)
    read(f)
      .split(/\r?\n/)
      .forEach((line, i) => {
        for (const sentence of line.split(/\.\s+/))
          if (mention.test(sentence) && DISPATCH.test(sentence)) hits.push(`${rel(f)}:${i + 1}`);
      });
  assert.deepEqual(hits, [], `main-session skills sent to a dispatch:\n${hits.join("\n")}`);
});
