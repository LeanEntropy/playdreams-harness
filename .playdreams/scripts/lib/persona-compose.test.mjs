// The persona composer (agent base/role-layer plan Task 3.3): inline and whole-line includes,
// scalars, every error of section 7.3, revision stability (runs, CRLF vs LF) and sensitivity (body,
// fragment, deps file; not an unrelated file), a missing dependency hashing as `absent`, and a
// legacy file passing through untouched. In-memory fsLike; no disk writes, no spawn.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import {
  claudeAgentText,
  composePersona,
  isRoleLayer,
  OVERLAY_MAX_BYTES,
  OVERLAY_MAX_LINES,
  overlayRel,
  personaProblem,
} from "./persona-compose.mjs";

const real = (rel) => nodeFs.readFileSync(nodePath.join(HARNESS_ROOT, rel), "utf8");
const SHARED = [
  ".playdreams/personas/roles.json",
  ".playdreams/personas/capabilities.json",
  ".playdreams/scripts/playdreams-mcp/pinned-catalogue.json",
  ".playdreams/scripts/playdreams-mcp/local-tools.json",
];
const REL = ".playdreams/personas/dani/agent.md";
const BODY = [
  "---",
  "name: dani",
  "layer: role",
  "---",
  "",
  "# Dani",
  "{{> greet}}",
  "- lead {{> tail}} after.",
  "",
].join("\n");

function tree(files = {}) {
  const map = new Map();
  const key = (p) => nodePath.resolve("/r", p).replaceAll("\\", "/");
  for (const rel of SHARED) map.set(key(rel), real(rel));
  map.set(
    key(".playdreams/personas/_base/greet.md"),
    "Hello from the base, {{role.displayName}}.\n",
  );
  map.set(key(".playdreams/personas/_base/tail.md"), "shared tail for {{role.id}}\n");
  map.set(key(".playdreams/personas/dani/GROWTH_ETHOS.md"), "ethos v1\n");
  for (const [rel, t] of Object.entries(files)) {
    if (t === null) map.delete(key(rel));
    else map.set(key(rel), t);
  }
  const fsLike = {
    readFileSync(p) {
      const k = key(p);
      if (!map.has(k)) throw Object.assign(new Error(`ENOENT ${k}`), { code: "ENOENT" });
      return map.get(k);
    },
    existsSync: (p) => map.has(key(p)),
  };
  return fsLike;
}
// A registry whose dani requires the two test fragments.
const roles = (required = ["greet", "tail"]) => {
  const doc = JSON.parse(real(".playdreams/personas/roles.json"));
  doc.roles.dani.base = { required };
  return JSON.stringify(doc);
};
const compose = (text = BODY, files = {}) =>
  composePersona({
    fsLike: tree({ ".playdreams/personas/roles.json": roles(), ...files }),
    root: "/r",
    rel: REL,
    text,
    models: { "growth-lead": "opus" },
  });

test("includes render inline and as a whole line, with scalars; frontmatter is generated", () => {
  const c = compose();
  assert.equal(
    c.rest,
    "\n# Dani\nHello from the base, Dani.\n- lead shared tail for dani after.\n",
  );
  assert.equal(c.meta.description, JSON.parse(roles()).roles.dani.description);
  assert.ok(c.meta.tools.includes("WebSearch"));
  const out = claudeAgentText(c, REL);
  assert.match(
    out,
    /^---\nname: dani\ndescription: .+\ntools: Read,Write,[^ ]+\nmodel: opus\n---\n<!-- GENERATED from \.playdreams\/personas\/dani\/agent\.md role=[0-9a-f]{12} base=[0-9a-f]{12} deps=[0-9a-f]{12} -- /,
  );
  assert.ok(
    out.endsWith("\n\n\n# Dani\nHello from the base, Dani.\n- lead shared tail for dani after.\n"),
  );
  assert.ok(
    !claudeAgentText({ ...c, meta: { ...c.meta, model: "inherit" } }, REL).includes("model:"),
  );
});

test("the log scalar is the log's path; a string field renders as itself", () => {
  const c = compose(BODY, {
    ".playdreams/personas/_base/greet.md": "log {{role.log}}, {{role.insightDomain}}\n",
  });
  assert.ok(c.rest.includes("log .playdreams/var/dani/growth-log.md, store tooling"), c.rest);
});

test("every composition error throws, naming the file", () => {
  const bad = (text, files, re) => assert.throws(() => compose(text, files), re);
  bad(
    BODY.replace("{{> greet}}", "{{> nope}}"),
    {},
    /agent\.md:7: unknown fragment \{\{> nope\}\}/,
  );
  bad(
    BODY,
    { ".playdreams/personas/_base/greet.md": "{{role.nokey}}\n" },
    /unknown \{\{role\.nokey\}\}/,
  );
  bad(BODY.replace("{{> tail}}", "x"), {}, /required fragment \{\{> tail\}\} is not included/);
  bad(`${BODY}{{> greet}}\n`, {}, /included twice/);
  bad(BODY.replace("# Dani", "# {{role.id}}"), {}, /agent\.md:6: a literal \{\{ is left/);
  bad(BODY.replace("layer: role", "layer: role\ntools: Read"), {}, /frontmatter key "tools"/);
  bad(BODY, { ".playdreams/personas/_base/agent.md": "x" }, /_base\/agent\.md/);
  bad(BODY, { ".playdreams/personas/_base/greet.md": "{{> tail}}\n" }, /nests an include/);
  bad(BODY.replace("layer: role", "layer: role\nvariant: moon"), {}, /no variant "moon"/);
  bad(BODY.replace("name: dani", "name: jen"), {}, /name must be "dani"/);
  bad(BODY, { ".playdreams/personas/capabilities.json": "{ corrupt" }, /capabilities\.json/);
});

test("revisions are stable across runs and across CRLF and LF checkouts", () => {
  const a = compose().revs;
  assert.deepEqual(compose().revs, a);
  const crlf = compose(BODY.replace(/\n/g, "\r\n"), {
    ".playdreams/personas/_base/greet.md": "Hello from the base, {{role.displayName}}.\r\n",
  });
  assert.deepEqual(crlf.revs, a);
  assert.ok(claudeAgentText(crlf, REL).includes("\r\n# Dani\r\n"));
  assert.ok(!claudeAgentText(crlf, REL).replace(/\r\n/g, "").includes("\n"));
});

test("a one-byte edit to the body, a fragment or a deps file changes its hash; an unrelated file does not", () => {
  const a = compose().revs;
  const body = compose(BODY.replace("# Dani", "# Danj")).revs;
  assert.notEqual(body.role, a.role);
  assert.equal(body.base, a.base);
  const frag = compose(BODY, {
    ".playdreams/personas/_base/tail.md": "shared tail for {{role.id}}!\n",
  }).revs;
  assert.notEqual(frag.base, a.base);
  assert.equal(frag.role, a.role);
  const dep = compose(BODY, { ".playdreams/personas/dani/GROWTH_ETHOS.md": "ethos v2\n" }).revs;
  assert.notEqual(dep.deps, a.deps);
  assert.deepEqual({ ...dep, deps: a.deps }, a);
  assert.deepEqual(compose(BODY, { ".playdreams/personas/jen/ART_ETHOS.md": "other\n" }).revs, a);
});

test("a missing dependency file hashes as `absent`, never an error", () => {
  const gone = compose(BODY, { ".playdreams/personas/dani/GROWTH_ETHOS.md": null }).revs;
  const literal = compose(BODY, { ".playdreams/personas/dani/GROWTH_ETHOS.md": "absent" }).revs;
  assert.equal(gone.deps, literal.deps);
});

test("a legacy file (no layer:) passes through; personaProblem judges both kinds", () => {
  const legacy = "---\nname: dani\ndescription: d\ntools: Read\nrole: growth-lead\n---\n\n# Dani\n";
  assert.deepEqual(compose(legacy), { legacy: true });
  assert.equal(isRoleLayer(legacy), false);
  assert.equal(isRoleLayer(BODY), true);
  const opts = (text) => ({
    fsLike: tree({ ".playdreams/personas/roles.json": roles() }),
    root: "/r",
    rel: REL,
    text,
  });
  assert.equal(personaProblem(opts("---\nname: dani\nrole: growth-lead\n---\nbody\n")), null);
  assert.equal(personaProblem(opts(BODY)), null);
  assert.match(personaProblem(opts("---\nname: dani\n---\nbody\n")), /without role/);
  assert.match(personaProblem(opts(BODY.replace("{{> tail}}", ""))), /required fragment/);
});

// The project overlay (.playdreams/var/<id>/persona.md, update residue fixes plan Step 6a).
const OVL = ".playdreams/var/dani/persona.md";
const SECTIONED = [
  "---",
  "name: dani",
  "layer: role",
  "---",
  "",
  "# Dani",
  "{{> greet}}",
  "",
  "## Decisions",
  "- one",
  "",
  "## Rules",
  "- lead {{> tail}} after.",
  "",
].join("\n");

test("an overlay section is appended to the end of the role section with the same heading", () => {
  const c = compose(SECTIONED, { [OVL]: "## Decisions\n- project bullet\n" });
  assert.ok(c.rest.includes("## Decisions\n- one\n- project bullet\n\n## Rules\n"), c.rest);
  assert.ok(!c.rest.includes("Project additions"));
});

test("an unmatched heading and text before the first heading go under ## Project additions", () => {
  const c = compose(SECTIONED, { [OVL]: "lead text\n\n## Nowhere\n- extra\n" });
  const tail = "after.\n\n## Project additions\n\nlead text\n\n## Nowhere\n- extra\n";
  assert.ok(c.rest.endsWith(tail), c.rest);
});

test("an overlay with {{ is refused, naming the file", () => {
  assert.throws(
    () => compose(SECTIONED, { [OVL]: "## Rules\n- {{> greet}}\n" }),
    /\.playdreams\/var\/dani\/persona\.md:2: .*\{\{/,
  );
});

test("an overlay over the cap is refused, naming the file", () => {
  const lines = Array.from({ length: OVERLAY_MAX_LINES + 1 }, (_, i) => `- ${i}`).join("\n");
  assert.throws(() => compose(SECTIONED, { [OVL]: `${lines}\n` }), /persona\.md: .*30 lines/);
  const big = `- ${"x".repeat(OVERLAY_MAX_BYTES)}\n`;
  assert.throws(() => compose(SECTIONED, { [OVL]: big }), /persona\.md: .*2048 bytes/);
});

test("no overlay gives output byte-identical to today; the overlay never moves revs.role", () => {
  const none = compose(SECTIONED);
  const empty = compose(SECTIONED, { [OVL]: "" });
  const withOvl = compose(SECTIONED, { [OVL]: "## Rules\n- x\n" });
  assert.equal(empty.rest, none.rest);
  assert.ok(none.rest.endsWith("## Rules\n- lead shared tail for dani after.\n"));
  assert.deepEqual(withOvl.revs, none.revs);
  assert.notEqual(withOvl.rest, none.rest);
});

test("an explicit overlay argument overrides the file; null means none", () => {
  const fsLike = tree({
    ".playdreams/personas/roles.json": roles(),
    [OVL]: "## Rules\n- from file\n",
  });
  const run = (overlay) =>
    composePersona({ fsLike, root: "/r", rel: REL, text: SECTIONED, models: {}, overlay }).rest;
  assert.ok(run(undefined).includes("- from file"));
  const arg = run("## Rules\n- from arg\n");
  assert.ok(arg.includes("- from arg") && !arg.includes("- from file"));
  assert.ok(!run(null).includes("- from"));
  assert.equal(overlayRel("dani"), OVL);
});

test("every persona's roles.json overrides name its overlay, so localRev attributes it", () => {
  const { roles: all } = JSON.parse(real(".playdreams/personas/roles.json"));
  for (const [id, e] of Object.entries(all))
    if (e.kind === "persona") assert.ok(e.overrides.includes(overlayRel(id)), id);
});
