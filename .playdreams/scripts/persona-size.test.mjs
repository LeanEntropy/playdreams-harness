// @policy-test
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { composePersona, isRoleLayer } from "./lib/persona-compose.mjs";
import { readToolInputs } from "./lib/persona-tools.mjs";
import { personaIds } from "./lib/roles.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readModels } from "./projection-build.mjs";

// ANTI-BLOAT GUARD. Every persona's composed agent (role layer + base fragments, plan 7.3 rule 6) is
// loaded on every adoption AND every dispatch, so it must stay lean — deep knowledge lives in
// read-on-demand extensions. Personas are found by readdir (a new persona dir is covered without
// editing this file). Per persona: frontmatter on line 1, the role file at most LINE_CEILING lines,
// a byte ceiling on the COMPOSED agent (a ratchet frozen at the end of Phase 3 — lower it when a
// persona shrinks, never raise it to fit an edit; an unlisted persona gets DEFAULT_BYTES), and a
// `description:` of at most DESC_MAX chars (it is read to pick the role). The shared
// _base fragments total at most BASE_MAX bytes.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PERSONAS = join(REPO_ROOT, ".playdreams", "personas");
const LINE_CEILING = 75;
const DESC_MAX = 250;
const DEFAULT_BYTES = 12_000;
const BYTE_CEILINGS = { civi: 11_015, dani: 12_202, jen: 17_426 };
const BASE_MAX = 4096;

/** A role-layer file composed against the harness tree; a legacy file as written. */
function composed(name, text) {
  if (!isRoleLayer(text)) return text;
  const rel = `.playdreams/personas/${name}/agent.md`;
  const inputs = () => readToolInputs({ fsLike: fs, root: REPO_ROOT });
  const models = readModels(undefined, REPO_ROOT);
  const c = composePersona({ fsLike: fs, root: REPO_ROOT, inputs, rel, text, models });
  return `---\ndescription: ${c.meta.description}\n---\n${c.rest}`;
}

/** Every persona dir holding an agent.md -> [{ name, text, source }] (CRLF normalised). */
function personas(root) {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      try {
        const source = readFileSync(join(root, d.name, "agent.md"), "utf8").replace(/\r\n/g, "\n");
        return [{ name: d.name, text: composed(d.name, source), source }];
      } catch {
        return [];
      }
    });
}

/** The guard's problems for one persona (empty = pass). */
function problems({ name, text, source = text }, ceilings = BYTE_CEILINGS) {
  const out = [];
  if (!text.startsWith("---"))
    out.push(`${name}/agent.md must open with '---' or its description isn't read`);
  const lines = source.split("\n").length;
  if (lines > LINE_CEILING)
    out.push(`${name}/agent.md is ${lines} lines (ceiling ${LINE_CEILING}) — move detail out`);
  const bytes = Buffer.byteLength(text);
  const max = ceilings[name] ?? DEFAULT_BYTES;
  if (bytes > max) out.push(`${name}/agent.md is ${bytes} B (ceiling ${max}) — move detail out`);
  const desc = /^description:[ \t]*(.*)$/m.exec(text.split("\n---")[0] ?? "")?.[1]?.trim();
  if (!desc) out.push(`${name}/agent.md has no description: line`);
  else if (desc.length > DESC_MAX)
    out.push(`${name}/agent.md description is ${desc.length} chars (max ${DESC_MAX})`);
  return out;
}

const found = personas(PERSONAS);

test("every shipped persona is found, Dani included", () => {
  for (const n of personaIds())
    assert.ok(
      found.some((p) => p.name === n),
      `${n} found`,
    );
});

for (const p of found)
  test(`${p.name} persona core stays lean and registrable`, () => {
    assert.deepEqual(problems(p), []);
  });

test("the harness tree ships no project persona overlay (.playdreams/var/<id>/persona.md)", () => {
  for (const id of personaIds()) {
    const rel = `.playdreams/var/${id}/persona.md`;
    assert.ok(!existsSync(join(REPO_ROOT, rel)), `${rel} is project-owned, never shipped`);
  }
});

test(`the shared _base fragments total at most ${BASE_MAX} bytes`, () => {
  const dir = join(PERSONAS, "_base");
  const total = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .reduce((n, f) => n + Buffer.byteLength(readFileSync(join(dir, f), "utf8")), 0);
  assert.ok(total <= BASE_MAX, `_base is ${total} B (max ${BASE_MAX})`);
});

function fixtureRoot(entries) {
  const root = makeTempDir("persona-size-");
  for (const [name, text] of Object.entries(entries)) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "agent.md"), text);
  }
  return root;
}
const fm = (desc) => `---\nname: x\ndescription: ${desc}\n---\n\n# X\n`;

test("a 251-char description fails; 250 passes", () => {
  const root = fixtureRoot({ long: fm("a".repeat(251)), ok: fm("a".repeat(250)) });
  const byName = Object.fromEntries(personas(root).map((p) => [p.name, problems(p)]));
  assert.match(byName.long.join("\n"), /description is 251 chars \(max 250\)/);
  assert.deepEqual(byName.ok, []);
});

test("an added persona dir is picked up and gets the default byte ceiling", () => {
  const big = `${fm("d")}${"x".repeat(DEFAULT_BYTES)}`;
  const root = fixtureRoot({ deploy: big, nofm: "name: y\n" });
  const byName = Object.fromEntries(personas(root).map((p) => [p.name, problems(p)]));
  assert.match(byName.deploy.join("\n"), /ceiling 12000/);
  assert.match(byName.nofm.join("\n"), /must open with '---'/);
});
