// The character-studio groups (template-manifest.json): an entry file and the code it loads stay at
// one version, a kept file never loses a name it imports, and the sidecar resolver keeps both rules.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { install, STOCK_HASHES_PATH } from "../install-into.mjs";
import { REPO_ROOT } from "../install-into-testkit.mjs";
import { planSidecars } from "../resolve-sidecars.mjs";
import { heldGroupLines } from "./import-group.mjs";
import { FOLLOW_LEAD, groupHolds, groupLines, memberMatcher } from "./install-file-groups.mjs";
import { hashManaged } from "./managed-hash.mjs";
import {
  get,
  put,
  STUDIO,
  startStudio,
  studioGroups,
  studioProject,
  studioSource,
  text,
} from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const S = (rel) => `${STUDIO}/${rel}`;
const JSON_FILE = S("plugin.json");
const MJS_FILE = S("plugin.mjs");
const noGit = () => {
  throw new Error("no git");
};
const line = (t) => `${t}\n// next\n`;
const mineTop = (root, rel) => put(root, rel, `// mine\n${text(root, rel)}`);

function updated({ first = {}, edits, prepare }) {
  const v1 = studioSource({ edits: first });
  const v2 = studioSource({ edits, version: "1.1.0", previous: [v1] });
  const target = studioProject();
  install({ sourceRoot: v1, targetRoot: target });
  prepare(target);
  return { v1, v2, target, report: install({ sourceRoot: v2, targetRoot: target }) };
}
const held = (report) => report.heldWithDependency.map((h) => h.file).sort();

test("the shipped groups: each entry file leads one and is a member of the other, all code follows", () => {
  const groups = studioGroups();
  assert.deepEqual(
    groups.map((g) => [g.lead, g.rule]),
    [
      [JSON_FILE, FOLLOW_LEAD],
      [MJS_FILE, FOLLOW_LEAD],
    ],
  );
  for (const g of groups) {
    const has = memberMatcher([g.lead, ...g.members]);
    for (const [dir, ext] of [
      ["", /^(plugin|pack)\.(mjs|json)$/],
      ["server/", /\.mjs$/],
      ["server/exporters/", /\.mjs$/],
      ["mcp/", /\.mjs$/],
      ["client/", /\.js$/],
      ["schemas/", /\.json$/],
      ["blender/", /\.py$/],
    ]) {
      const files = readdirSync(join(REPO_ROOT, STUDIO, dir)).filter((f) => ext.test(f));
      assert.ok(files.length, dir);
      for (const f of files) assert.ok(has(S(dir + f)), `${g.id} misses ${dir}${f}`);
    }
  }
});

test("with both entry files kept, a member waits on both and one line names both", () => {
  const h = groupHolds({
    groups: studioGroups(),
    kept: new Set([JSON_FILE, MJS_FILE]),
    staged: [{ relN: S("client/main.js") }],
  });
  assert.deepEqual(h.get(S("client/main.js")).dependsOn, [JSON_FILE, MJS_FILE]);
  const lines = groupLines(h);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /plugin\.json, \S*plugin\.mjs do \(/);
});

// Upstream drops a name (oldHelper) the project's edited vision.mjs still imports. Whether upstream
// changed vision.mjs too (a sidecar) or not (kept with no sidecar), the studio would not start.
const COMPAT = "server/node-compat.mjs";
const VISION = "server/vision.mjs";
const useOld = (root) =>
  put(
    root,
    S(VISION),
    `import { oldHelper } from "./node-compat.mjs";\nvoid oldHelper;\n${text(root, S(VISION))}`,
  );
const DROP = {
  first: { [COMPAT]: (t) => `${t}\nexport const oldHelper = 1;\n` },
  prepare: useOld,
};

for (const [name, more] of [
  ["upstream left the edited file alone", {}],
  ["upstream changed the edited file too", { [VISION]: (t) => `// theirs\n${t}` }],
])
  test(`a file that dropped a name an edited file imports stays with it: ${name}`, () => {
    const { v1, v2, target, report } = updated({
      ...DROP,
      edits: { "server/png.mjs": line, "plugin.json": (t) => t.replace("{", "{ "), ...more },
    });
    const started = startStudio(target);
    assert.ok(started.ok, started.out);
    assert.deepEqual(held(report), [S(COMPAT)], "only that file waits");
    const hold = new Map([[S(COMPAT), report.heldWithDependency[0]]]);
    assert.match(
      heldGroupLines(hold)[0],
      /no longer has oldHelper, which your \S*vision\.mjs imports/,
    );
    assert.deepEqual(get(target, S(COMPAT)), get(v1, S(COMPAT)));
    assert.deepEqual(get(target, S("server/png.mjs")), get(v2, S("server/png.mjs")));
    assert.match(text(target, S(VISION)), /oldHelper/);

    // The resolver waits for the edit to go, then lets the file in.
    const plan = () =>
      planSidecars({ root: target, gitRunner: noGit, report }).entries.find(
        (e) => e.file === S(COMPAT),
      );
    assert.deepEqual([plan().verdict, plan().auto], ["MERGE", false]);
    assert.match(plan().evidence, /still imports oldHelper/);
    put(target, S(VISION), get(v2, S(VISION)));
    assert.equal(plan().auto, true);
  });

test("a host script that needs a name a held plugin file lacks waits with it", () => {
  const HOST = ".playdreams/scripts/characters-inspect-publish.mjs";
  const v1 = studioSource();
  const v2 = studioSource({
    version: "1.1.0",
    previous: [v1],
    edits: {
      "plugin.json": (t) => t.replace(/"version": *"[^"]*"/, '"version": "9.0.0"'),
      "server/inspect-publish.mjs": (t) => `${t}\nexport const fresh = 1;\n`,
    },
  });
  for (const [root, body] of [
    [v1, "export {};\n"],
    [
      v2,
      'import { fresh } from "../studio-plugins/characters/server/inspect-publish.mjs";\nvoid fresh;\n',
    ],
  ]) {
    put(root, HOST, body);
    const p = ".playdreams/template-manifest.json";
    const m = JSON.parse(text(root, p));
    m.managed.files.push(HOST);
    put(root, p, JSON.stringify(m));
    const h = JSON.parse(text(root, STOCK_HASHES_PATH));
    h[HOST] = [hashManaged(HOST, "export {};\n"), hashManaged(HOST, get(root, HOST))];
    put(root, STOCK_HASHES_PATH, JSON.stringify(h));
  }
  const target = makeTempDir("studio-host-");
  install({ sourceRoot: v1, targetRoot: target });
  put(
    target,
    JSON_FILE,
    text(target, JSON_FILE).replace(/"version": *"[^"]*"/, '"version": "mine"'),
  );
  const report = install({ sourceRoot: v2, targetRoot: target });
  assert.equal(text(target, HOST), "export {};\n");
  assert.deepEqual(held(report), [HOST, S("server/inspect-publish.mjs")].sort());
});

test("the resolver keeps held members waiting while their entry file is unresolved", () => {
  const { v2, target, report } = updated({
    edits: {
      "plugin.json": (t) => t.replace(/"version": *"[^"]*"/, '"version": "9.0.0"'),
      "plugin.mjs": line,
      "client/main.js": line,
    },
    prepare: (root) =>
      put(
        root,
        JSON_FILE,
        text(root, JSON_FILE).replace(/"version": *"[^"]*"/, '"version": "mine"'),
      ),
  });
  assert.deepEqual(held(report), [S("client/main.js"), MJS_FILE]);
  const rows = () => {
    const { entries } = planSidecars({ root: target, gitRunner: noGit, report });
    return Object.fromEntries(entries.map((e) => [e.file, e.auto]));
  };
  const waiting = { [JSON_FILE]: false, [MJS_FILE]: false, [S("client/main.js")]: false };
  assert.deepEqual(rows(), waiting);
  // Resolved by hand: the entry file takes the new version and its sidecar goes.
  put(target, JSON_FILE, get(v2, JSON_FILE));
  rmSync(join(target, `${JSON_FILE}.harness-new`));
  assert.deepEqual(rows(), { [MJS_FILE]: true, [S("client/main.js")]: true });
});

test("an edited client page holds nothing back", () => {
  const { v2, target, report } = updated({
    edits: {
      "client/main.js": (t) => `// theirs\n${t}`,
      "plugin.mjs": line,
      "client/tint.js": line,
    },
    prepare: (root) => mineTop(root, S("client/main.js")),
  });
  assert.deepEqual(held(report), []);
  assert.ok(existsSync(join(target, `${S("client/main.js")}.harness-new`)));
  for (const rel of ["plugin.mjs", "client/tint.js"])
    assert.deepEqual(get(target, S(rel)), get(v2, S(rel)));
});
