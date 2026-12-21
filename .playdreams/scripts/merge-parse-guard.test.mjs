// A textually clean 3-way merge is not a valid file. Observed in a real v1.203.0 -> v1.207.1 update:
// the project had patched action-registry.mjs with an import, upstream added the IDENTICAL import at
// a different line, git merge-file merged both "cleanly", and the duplicate binding was a SyntaxError
// that took the PlayDreams MCP server down. Both auto-merge paths must refuse to land a merged
// JavaScript/JSON result that does not parse: resolve-sidecars (update --resolve) and install's
// in-place merge against the recorded base.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { writeBaseRecord } from "./lib/install-base.mjs";
import { createBaseApply } from "./lib/install-base-apply.mjs";
import { mergeParseError } from "./lib/merge-parse-check.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { settledLines } from "./lib/update-resolved-lines.mjs";
import { applyPlan, planSidecars, renderPlan } from "./resolve-sidecars.mjs";

const ROOT = "/proj";
const J = (p) => join(ROOT, p);
const REG = ".playdreams/scripts/playdreams-mcp/action-registry.mjs";
const IMPORT = 'import { projectActions } from "../project-tabs.mjs";';

const txt = (lines) => `${lines.join("\n")}\n`;
const BASE = [
  'import { artActions } from "./art-actions.mjs";',
  'import { chatActions } from "./chat-actions.mjs";',
  "",
  "// The registry every studio/MCP surface reads.",
  "const groups = [];",
  "groups.push(artActions);",
  "groups.push(chatActions);",
  "",
  "export function allActions() {",
  "  return groups.flat();",
  "}",
  "",
  "export const VERSION = 1;",
];
// ours: the import at line 3 (with the other imports) and its use.
const OURS = [
  ...BASE.slice(0, 2),
  IMPORT,
  ...BASE.slice(2, 7),
  "groups.push(projectActions);",
  ...BASE.slice(7),
];
// theirs: the SAME import much further down, plus an unrelated change at the end.
const THEIRS = [...BASE.slice(0, 11), "", IMPORT, "export const VERSION = 2;"];
// a positive control: upstream changes only the end, no clashing binding.
const THEIRS_OK = [...BASE.slice(0, 12), "export const VERSION = 2;"];

function fakeFs(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [join(k), v]));
  const norm = (p) => join(p);
  return {
    _store: store,
    existsSync: (p) => store.has(norm(p)),
    readFileSync: (p) => {
      const k = norm(p);
      if (!store.has(k)) throw new Error(`ENOENT ${k}`);
      return store.get(k);
    },
    writeFileSync: (p, data) => store.set(norm(p), data),
    rmSync: (p) => store.delete(norm(p)),
    mkdirSync: () => {},
    readdirSync(p, opts) {
      const dir = norm(p);
      const prefix = dir.endsWith(join("/")) ? dir : dir + join("/").slice(-1);
      const names = new Map();
      for (const k of store.keys()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (!rest) continue;
        const seg = rest.split(/[\\/]/)[0];
        if (!names.has(seg)) names.set(seg, rest.length > seg.length);
      }
      if (!names.size && !store.has(dir)) throw new Error(`ENOENT ${dir}`);
      const out = [...names].map(([name, isDir]) => ({ name, isDirectory: () => isDir }));
      return opts?.withFileTypes ? out : out.map((e) => e.name);
    },
  };
}

function project({ ours, theirs, base }) {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(REG)]: ours,
    [J(`${REG}.harness-new`)]: theirs,
  });
  const git = (args) => {
    if (args[0] === "ls-tree") return `${args.at(-1)}\n`;
    if (args[0] === "show" && args[1].endsWith(`:${REG}`)) return base;
    if (args[0] === "cat-file" || args[0] === "status") return "";
    throw new Error(`no such object ${args.join(" ")}`);
  };
  return { fs, git };
}
const plan = ({ fs, git }) =>
  planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: {},
    previousCommit: "SHA",
    upstreamDir: "/up",
    currentVersion: "2.0",
  });

test("resolve: the duplicate-import merge is refused; your file and the sidecar stay", () => {
  const p = project({ base: txt(BASE), ours: txt(OURS), theirs: txt(THEIRS) });
  const pl = plan(p);
  const e = pl.entries.find((x) => x.file === REG);
  assert.equal(e.verdict, "MERGE", `expected a refused merge, got ${e.verdict}: ${e.evidence}`);
  assert.equal(e.auto, false);
  assert.match(e.evidence, /merged result does not parse \(.*projectActions.*\)/);
  assert.match(e.evidence, /kept yours, sidecar left for review/);
  assert.ok(pl.residue.includes(REG));
  const { applied } = applyPlan({ fsLike: p.fs, root: ROOT, plan: pl });
  assert.deepEqual(applied, []);
  assert.equal(p.fs._store.get(J(REG)), txt(OURS), "your file is unchanged");
  assert.equal(p.fs._store.get(J(`${REG}.harness-new`)), txt(THEIRS), "the sidecar is kept");
  const rendered = renderPlan(pl, { apply: true }).join("\n");
  assert.ok(rendered.includes(`${REG}: merged result does not parse`), rendered);
});

test("resolve: a clean merge that parses still lands (positive control)", () => {
  const p = project({ base: txt(BASE), ours: txt(OURS), theirs: txt(THEIRS_OK) });
  const pl = plan(p);
  const e = pl.entries.find((x) => x.file === REG);
  assert.equal(e.verdict, "MERGED", e.evidence);
  assert.equal(e.auto, true);
  const { applied } = applyPlan({ fsLike: p.fs, root: ROOT, plan: pl });
  assert.deepEqual(
    applied.map((a) => a.file),
    [REG],
  );
  const landed = p.fs._store.get(J(REG));
  assert.ok(landed.includes(IMPORT) && landed.includes("VERSION = 2"), landed);
  assert.equal(p.fs.existsSync(J(`${REG}.harness-new`)), false, "sidecar consumed");
});

// install's in-place merge against the recorded base (lib/install-base-apply.mjs).
const decideOver = (rel, { base, ours, theirs }) => {
  const t = makeTempDir("pd-mpg-dec-");
  writeBaseRecord(t, {
    version: "1",
    commit: null,
    files: { [rel]: hashContent(base) },
    blobs: new Map([[hashContent(base), base]]),
  });
  const ba = createBaseApply({
    sourceRoot: t,
    targetRoot: t,
    stockHashes: {},
    seedHashes: {},
    hash: hashContent,
    inManagedHashScope: () => true,
  });
  return ba.decide(rel, rel, ours, theirs);
};

test("install: the duplicate-import merge is a conflict (sidecar), never merged in place", () => {
  const d = decideOver(REG, { base: txt(BASE), ours: txt(OURS), theirs: txt(THEIRS) });
  assert.equal(d.verdict, "conflict", `expected conflict, got ${d.verdict}`);
  assert.match(d.parseError ?? "", /projectActions/);
});

test("install: a clean merge that parses is still merged in place (positive control)", () => {
  const d = decideOver(REG, { base: txt(BASE), ours: txt(OURS), theirs: txt(THEIRS_OK) });
  assert.equal(d.verdict, "merged");
  assert.ok(d.content.includes(IMPORT) && d.content.includes("VERSION = 2"));
});

// lib/merge-parse-check.mjs on its own.
test("mergeParseError: JSON, .cjs and an unjudgeable merge", () => {
  const ok = '{\n  "a": 1\n}\n';
  assert.match(
    mergeParseError({ rel: "x.json", merged: '{\n  "a": 1,\n}\n', ours: ok, theirs: ok }) ?? "",
    /JSON/,
  );
  assert.equal(mergeParseError({ rel: "x.json", merged: ok, ours: ok, theirs: ok }), null);
  const dup = "const a = require('a');\nconst a = require('a');\n";
  assert.match(
    mergeParseError({
      rel: "x.cjs",
      merged: dup,
      ours: "const a = 1;\n",
      theirs: "const b = 2;\n",
    }) ?? "",
    /already been declared/,
  );
  // .js with no package.json: either module kind may read it, so ESM syntax parses.
  assert.equal(
    mergeParseError({
      rel: "x.js",
      merged: 'import a from "a";\nexport { a };\n',
      ours: "",
      theirs: "",
    }),
    null,
  );
  // neither input parses (e.g. JSONC): nothing to judge the merge against, so it is not refused.
  const jsonc = '{\n  // note\n  "a": 1\n}\n';
  assert.equal(mergeParseError({ rel: "x.json", merged: jsonc, ours: jsonc, theirs: jsonc }), null);
  assert.equal(mergeParseError({ rel: "x.md", merged: "{", ours: "", theirs: "" }), null);
});

test("install's report line names the file and the parse error", () => {
  assert.deepEqual(
    settledLines({ mergeUnparsable: [{ file: "a\\b.mjs", error: "SyntaxError: x" }] }),
    [
      "[install] a/b.mjs: merged result does not parse (SyntaxError: x); kept yours, sidecar left for review",
    ],
  );
});
