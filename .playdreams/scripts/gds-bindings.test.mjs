// @policy-test
// GDS variable-binding guard (insight I242): the vendored `_bmad/gds` workflows read
// their variables from `_bmad/gds/config.yaml` ("Load config ... and resolve: ..."),
// but the harness ships no BMAD config. An unbound `{output_folder}` sent a workflow's
// output to a literal `{output_folder}/` directory. So every canonical wrapper that
// runs a GDS workflow must carry the bindings itself, as `- \`{var}\` = value` lines.
//
// For each wrapper, the variables its workflow reads are collected from the workflow's
// own files (read-only): every name a "Load ... config" passage resolves, plus every
// `{var}` token that is a BMAD config/path key. All must be bound in the wrapper.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = path.join(REPO_ROOT, ".playdreams", "skills");

// BMAD module-config and path keys a workflow expects its runtime to supply. Template
// placeholders (`{{game_name}}`, `{protagonist_name}`, ...) are filled from content and
// are deliberately not here; workflow-local names (`{skill-root}`, `{doc_workspace}`,
// `workflow_path:` frontmatter) are defined by the workflow itself.
const CONFIG_KEYS = new Set([
  "output_folder",
  "project_name",
  "user_name",
  "communication_language",
  "document_output_language",
  "game_dev_experience",
  "planning_artifacts",
  "implementation_artifacts",
  "project_knowledge",
  "date",
  "main_config",
  "module_config",
  "installed_path",
]);

const WORKFLOW_REF = /_bmad\/gds\/workflows\/[\w./-]+?\/SKILL\.md/g;
const TOKEN = /\{([a-z][a-z0-9_]*)\}/g;
const NAME_IN_PASSAGE = /[`{]([a-z][a-z0-9_]*)[`}]/g;
const BINDING = /^\s*-\s+`\{([a-z][a-z0-9_]*)\}`\s+=\s+(.+)$/gm;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.(md|toml|csv|yaml|json)$/.test(name)) out.push(abs);
  }
  return out;
}

// Names resolved by a "Load ... config" passage: the load line plus its continuation
// (bullets or wrapped prose) up to a blank line, a heading or the next numbered step.
function configPassageNames(text) {
  const names = new Set();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/\bload\b.*\bconfig\b/i.test(lines[i])) continue;
    const passage = [lines[i]];
    let seenContent = false;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (/^\s*#/.test(line) || /^\s*\d+\.\s/.test(line)) break;
      if (line.trim() === "") {
        if (seenContent) break;
        continue;
      }
      seenContent = true;
      passage.push(line);
    }
    for (const m of passage.join("\n").matchAll(NAME_IN_PASSAGE)) names.add(m[1]);
  }
  return names;
}

function requiredBindings(workflowDir) {
  const required = new Set(["output_folder"]);
  for (const file of walk(workflowDir)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(TOKEN)) if (CONFIG_KEYS.has(m[1])) required.add(m[1]);
    for (const name of configPassageNames(text)) required.add(name);
  }
  return required;
}

function boundVars(wrapperText) {
  const bound = new Map();
  for (const m of wrapperText.matchAll(BINDING)) bound.set(m[1], m[2].trim());
  return bound;
}

function wrappers() {
  return readdirSync(SKILLS)
    .filter((name) => name === "brainstorm" || name.startsWith("gds-"))
    .map((name) => ({ name, file: path.join(SKILLS, name, "SKILL.md") }))
    .filter(({ file }) => existsSync(file))
    .map((w) => {
      const text = readFileSync(w.file, "utf8");
      const refs = [...new Set([...text.matchAll(WORKFLOW_REF)].map((m) => m[0]))];
      return { ...w, text, workflowDirs: refs.map((r) => path.dirname(path.join(REPO_ROOT, r))) };
    })
    .filter((w) => w.workflowDirs.length > 0);
}

test("the wrapper set is discovered (brainstorm + gds-* wrappers that run a workflow)", () => {
  const names = wrappers().map((w) => w.name);
  assert.ok(names.includes("brainstorm"), `brainstorm missing from ${names}`);
  assert.ok(names.includes("gds-gdd"), `gds-gdd missing from ${names}`);
  assert.ok(names.length >= 6, `expected >= 6 wrappers, found ${names.length}: ${names}`);
});

test("config-passage parsing picks bullet lists and inline lists", () => {
  const bullets =
    "Load config from `{project-root}/config.yaml` and resolve:\n\n- `user_name`\n- `date` as now\n\n### Next\n- `nope`";
  assert.deepEqual([...configPassageNames(bullets)].sort(), ["date", "user_name"]);
  const inline =
    "5. Load `{project-root}/config.yaml`. Resolve `{planning_artifacts}`, `{date}`.\n6. Greet `{other}`.";
  assert.deepEqual([...configPassageNames(inline)].sort(), ["date", "planning_artifacts"]);
});

for (const w of wrappers()) {
  test(`${w.name}: binds every variable its GDS workflow reads`, () => {
    const bound = boundVars(w.text);
    for (const dir of w.workflowDirs) {
      assert.ok(existsSync(dir), `${w.name}: workflow dir missing: ${dir}`);
      const missing = [...requiredBindings(dir)].filter((v) => !bound.has(v)).sort();
      assert.deepEqual(
        missing,
        [],
        `${w.name} leaves unbound: ${missing.map((v) => `{${v}}`).join(", ")}`,
      );
    }
  });

  test(`${w.name}: binds {output_folder} to docs`, () => {
    assert.equal(boundVars(w.text).get("output_folder"), "`docs`");
  });
}
