// @policy-test
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// NON-NEGOTIABLE #5, AS A TEST. "Never hardcode a model — resolve via model-router.mjs" was a
// sentence in the doctrine asking every author to remember it, and precompact-save.mjs quietly
// violated it for months with a model id that was never even real. A rule with a decidable answer
// belongs in code: this guard scans every runtime module under .playdreams/{scripts,hooks} and
// fails if a Claude/GPT LLM model id appears as a literal value.
//
// THE MATCH IS AN EXACT WHOLE STRING LITERAL (`"claude-haiku-4-5"`), not a substring. That is the
// shape of an id being USED — passed as `model:`, keyed in a map — and it deliberately does not
// flag an id MENTIONED inside prose (a rendered doc paragraph, a comment). Documentation naming a
// model is not a hardcoded dispatch target.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The one file allowed to name a Claude model id, and why:
//   model-router.mjs  — the tier authority; it maps Claude Code's own model names onto tiers.
//   lib/model-profiles.mjs — the router's per-model profile data (aliases), split out for the line cap.
// External (Codex) review ids are DATA, never code: they live only in the bundled policy
// (.playdreams/tool-compat.json `models.codex`) and the project's selection file. model-api-ids.mjs
// is a loader with no literals, and NO runtime module — router included — may hold a `gpt-<digit>`
// literal (the second test below).
const ID_MAP_FILES = new Set([
  ".playdreams/scripts/model-router.mjs",
  ".playdreams/scripts/lib/model-profiles.mjs",
]);

// `gpt-image-*` is an IMAGE-generation model, not an LLM dispatch tier. Jen's art pipeline selects
// it through its own config surface (JEN_* in .env via jen-config.mjs) and the model router has no
// tier for it — it is a different system, out of this rule's scope. Named here so the exclusion is
// a recorded decision rather than a silent regex gap.
const OUT_OF_SCOPE = /^gpt-image(-|$)/;

// A Claude/GPT LLM model id. `claude-md` / `claude-code` are harness nouns (CLAUDE.md, Claude Code),
// not models — excluded by requiring a version-ish segment after the family name.
const LLM_MODEL_ID =
  /^(?:claude-(?:opus|sonnet|haiku|fable|mythos|instant)(?:-[a-z0-9.]+)*|gpt-[0-9][a-z0-9.-]*)$/;

// Collect every string literal in `source`, skipping comments. A regex alone can't do this: a
// naive scan flags an id named in a `// comment` (this very file's rationale comment tripped its
// own guard), while naively stripping `//` first eats the tail of any line containing a URL. So:
// a small state scanner over the source — code / line-comment / block-comment / "…" / '…' / `…`.
// Comments are inert text; only literals can be a dispatch target.
export function stringLiterals(source) {
  const out = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      let value = "";
      i++;
      while (i < source.length && source[i] !== quote) {
        // An escape means the literal is not a bare id; consume the pair and keep scanning so the
        // closing quote is still found correctly.
        if (source[i] === "\\") {
          value += source[i] + (source[i + 1] ?? "");
          i += 2;
          continue;
        }
        value += source[i];
        i++;
      }
      i++;
      out.push(value);
      continue;
    }
    i++;
  }
  return out;
}

export function findHardcodedModelIds(source) {
  const found = stringLiterals(source).filter(
    (value) => value && !OUT_OF_SCOPE.test(value) && LLM_MODEL_ID.test(value),
  );
  return [...new Set(found)];
}

function walkModules(dir, relBase, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const rel = `${relBase}/${e.name}`;
    const abs = join(dir, e.name);
    if (e.isDirectory()) {
      walkModules(abs, rel, out);
      continue;
    }
    // Unit tests never ship and legitimately carry model ids as fixtures.
    if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
    out.push({ rel, abs });
  }
  return out;
}

test("NON-NEGOTIABLE #5: no runtime module hardcodes an LLM model id", () => {
  const offenders = [];
  for (const sub of [".playdreams/scripts", ".playdreams/hooks"]) {
    const abs = join(REPO_ROOT, sub);
    if (!existsSync(abs)) continue;
    for (const { rel, abs: file } of walkModules(abs, sub, [])) {
      if (ID_MAP_FILES.has(rel)) continue;
      const ids = findHardcodedModelIds(readFileSync(file, "utf8"));
      if (ids.length) offenders.push(`${rel} -> ${ids.join(", ")}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `hardcoded LLM model id(s) — resolve the TIER via model-router.mjs; an external review id belongs in the policy data (tool-compat.json models.codex): ${offenders.join(" | ")}`,
  );
});

test("the guard recognises a hardcode and ignores a prose mention", () => {
  // Positive: the exact shape precompact-save.mjs used to carry.
  assert.deepEqual(findHardcodedModelIds('const b = { model: "claude-haiku-4-20250414" };'), [
    "claude-haiku-4-20250414",
  ]);
  assert.deepEqual(findHardcodedModelIds("const m = 'claude-opus-5';"), ["claude-opus-5"]);
  // Negative: a doc paragraph naming a model is not a dispatch target.
  assert.deepEqual(
    findHardcodedModelIds("const doc = `External sanctioned reviewer: gpt-5.5 via codex exec.`;"),
    [],
  );
  // Negative: harness nouns and the image-generation family.
  assert.deepEqual(
    findHardcodedModelIds('const p = "claude-md-blocks.mjs"; const i = "gpt-image-2";'),
    [],
  );
  // Negative: an id named in a comment is inert (this file's own rationale comment tripped this).
  assert.deepEqual(findHardcodedModelIds('// it used to say "claude-haiku-4-20250414" here'), []);
  assert.deepEqual(findHardcodedModelIds("/* was `claude-opus-5` */ const x = 1;"), []);
  // Negative: a URL's `//` must not be mistaken for a comment and eat the rest of the line.
  assert.deepEqual(stringLiterals('const u = "https://api.anthropic.com"; const m = "sonnet";'), [
    "https://api.anthropic.com",
    "sonnet",
  ]);
});

test("no runtime module holds a Codex (gpt-<digit>) model-id literal, the router included", () => {
  const offenders = [];
  for (const sub of [".playdreams/scripts", ".playdreams/hooks"]) {
    const abs = join(REPO_ROOT, sub);
    if (!existsSync(abs)) continue;
    for (const { rel, abs: file } of walkModules(abs, sub, [])) {
      const ids = findHardcodedModelIds(readFileSync(file, "utf8")).filter((id) =>
        /^gpt-\d/.test(id),
      );
      if (ids.length) offenders.push(`${rel} -> ${ids.join(", ")}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `move these ids into tool-compat.json models.codex: ${offenders.join(" | ")}`,
  );
});

// A prose rule with a decidable answer: the always-on doctrine and the on-demand extensions name
// ROLES and point at `models show`; a concrete id there goes stale the day a model changes.
test("the doctrine and the agent extensions name no gpt-<digit> model id", () => {
  const files = [".playdreams/harness-doctrine.md"];
  const walkMd = (dir, rel) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walkMd(join(dir, e.name), `${rel}/${e.name}`);
      else if (e.name.endsWith(".md") && rel.includes("agent-extensions"))
        files.push(`${rel}/${e.name}`);
    }
  };
  walkMd(join(REPO_ROOT, ".playdreams/agent-extensions"), ".playdreams/agent-extensions");
  walkMd(join(REPO_ROOT, ".playdreams/engines"), ".playdreams/engines");
  assert.ok(files.length > 20, `expected to scan the extensions, scanned ${files.length}`);
  const hits = files.filter((f) => /\bgpt-\d/.test(readFileSync(join(REPO_ROOT, f), "utf8")));
  assert.deepEqual(
    hits,
    [],
    `replace the concrete id with role language + \`models show\`: ${hits.join(", ")}`,
  );
});
