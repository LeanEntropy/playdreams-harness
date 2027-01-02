// The role registry loader (plan Task 2.1): schema rules (section 7.1), one read per process,
// the shipped fallback on a missing or corrupt file, resolution from import.meta.url, no spawn, and
// the one identity matcher.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import nodeFs from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  knowledgeRoles,
  loadRoles,
  matchRoleId,
  personaIds,
  ROLES_FILE,
  reasonCodes,
  researchRoles,
  roleById,
  rolesDegraded,
  roleVarDir,
  trackIds,
  trackOf,
  trackPersonaIds,
  validateRoles,
} from "./roles.mjs";
import { FALLBACK_ROLES } from "./roles-fallback.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const shipped = () => JSON.parse(nodeFs.readFileSync(ROLES_FILE, "utf8"));
const withRole = (id, entry) => {
  const doc = shipped();
  doc.roles[id] = entry;
  return doc;
};
const persona = (over = {}) => ({ ...structuredClone(shipped().roles.civi), ...over });

test("the shipped registry passes its own schema", () => {
  assert.deepEqual(validateRoles(shipped()), []);
});

test("schema: a separator in a role id is refused (release-agent)", () => {
  const errs = validateRoles(withRole("release-agent", persona()));
  assert.match(errs.join("\n"), /role id "release-agent"/);
});

test("schema: an id that is another id plus a separator suffix is refused", () => {
  const doc = withRole("civi_ui", persona());
  assert.match(validateRoles(doc).join("\n"), /civi_ui/);
});

test("schema: unknown keys, missing required keys and a persona without `other` are refused", () => {
  const extra = validateRoles(withRole("deploy", persona({ flavour: "x" })));
  assert.match(extra.join("\n"), /deploy: unknown key "flavour"/);
  const p = persona();
  delete p.modelRole;
  assert.match(validateRoles(withRole("deploy", p)).join("\n"), /deploy: missing "modelRole"/);
  const noOther = persona({ reasonCodes: ["scope-creep"] });
  assert.match(validateRoles(withRole("deploy", noOther)).join("\n"), /deploy: reasonCodes/);
  const top = { ...shipped(), extra: 1 };
  assert.match(validateRoles(top).join("\n"), /unknown top-level key "extra"/);
});

test("schema: pathRules owners, tracks and descriptions resolve", () => {
  const doc = shipped();
  doc.pathRules.push({ owner: "nobody", prefix: "x/" });
  assert.match(validateRoles(doc).join("\n"), /pathRules\[\d+\]: owner "nobody"/);
  const two = shipped();
  two.pathRules.push({ owner: "jen", prefix: "x/", basename: "y" });
  assert.match(validateRoles(two).join("\n"), /exactly one of prefix, basename, regex/);
  const t = shipped();
  t.tracks = ["jen", "civi"];
  assert.match(validateRoles(t).join("\n"), /tracks: missing "dani"/);
  const long = validateRoles(withRole("deploy", persona({ description: "x".repeat(251) })));
  assert.match(long.join("\n"), /deploy: description is 251 chars/);
  // An empty lexicon is valid (a scaffolded role starts with one; the role contract lists it).
  const lex = persona();
  lex.domain = { ...lex.domain, strong: [] };
  assert.doesNotMatch(validateRoles(withRole("deploy", lex)).join("\n"), /domain\.strong/);
  lex.domain = { ...lex.domain, strong: "release build" };
  assert.match(validateRoles(withRole("deploy", lex)).join("\n"), /deploy: domain.strong/);
});

test("schema: base and variants (plan 7.3, D9) — names, duplicates, unknown keys, description cap", () => {
  const bad = (over) => validateRoles(withRole("civi", persona(over))).join("\n");
  assert.equal(bad({ variants: {} }), "");
  assert.match(bad({ base: { required: ["Bad_Name"] } }), /not a fragment name/);
  assert.match(bad({ base: { required: ["run-log", "run-log"] } }), /twice/);
  assert.match(bad({ base: { required: [], extra: 1 } }), /unknown key "extra"/);
  assert.match(bad({ variants: { web: { description: "x", tools: [] } } }), /unknown key "tools"/);
  assert.match(bad({ variants: { "web-x": { description: "x" } } }), /variant name/);
  assert.match(bad({ variants: { web: { description: "d".repeat(251) } } }), /at most 250/);
});

test("selectors over the shipped registry", () => {
  assert.deepEqual(personaIds(), ["civi", "jen", "dani"]);
  assert.deepEqual(trackIds(), ["jen", "civi", "dani", "dev"]);
  assert.deepEqual(trackPersonaIds(), ["jen", "civi", "dani"]);
  assert.deepEqual(knowledgeRoles(), ["civi", "jen", "dani", "engineering"]);
  assert.deepEqual(researchRoles(), ["civi", "jen", "dani", "engineering"]);
  assert.equal(trackOf("engineering"), "dev");
  assert.equal(trackOf("civi"), "civi");
  assert.equal(trackOf("harness"), null);
  assert.equal(roleById("jen").displayName, "Jen");
  assert.equal(roleById("nope"), null);
  assert.equal(reasonCodes().jen.at(-1), "other");
  assert.equal(roleVarDir("dani"), ".playdreams/var/dani");
  assert.equal(roleVarDir("deploy"), ".playdreams/var/deploy");
  assert.equal(rolesDegraded(), false);
});

const countingFs = (files) => {
  const reads = [];
  return {
    reads,
    fs: {
      readFileSync: (p) => {
        reads.push(String(p));
        if (!Object.hasOwn(files, p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return files[p];
      },
      existsSync: (p) => Object.hasOwn(files, p),
    },
  };
};

test("one read per process: every selector shares one memoized load (counting fsLike)", () => {
  const { fs, reads } = countingFs({ "/r/roles.json": JSON.stringify(shipped()) });
  const opts = { fsLike: fs, path: "/r/roles.json" };
  const reg = loadRoles(opts);
  loadRoles(opts);
  personaIds(loadRoles(opts));
  trackIds(loadRoles(opts));
  assert.equal(reads.length, 1);
  assert.equal(reg.degraded, false);
});

test("a missing or corrupt file returns the fallback with degraded: true and never throws", () => {
  for (const files of [{}, { "/r/roles.json": "{ not json" }, { "/r/roles.json": "[]" }]) {
    const { fs } = countingFs(files);
    const reg = loadRoles({ fsLike: fs, path: "/r/roles.json" });
    assert.equal(reg.degraded, true);
    assert.ok(reg.reason);
    assert.deepEqual(personaIds(reg), ["civi", "jen", "dani"]);
  }
  const bad = shipped();
  bad.roles["release-agent"] = persona();
  const { fs } = countingFs({ "/r/roles.json": JSON.stringify(bad) });
  const reg = loadRoles({ fsLike: fs, path: "/r/roles.json" });
  assert.equal(reg.degraded, true, "a schema-invalid file is degraded too");
  assert.equal(roleById("release-agent", reg), null);
});

test("back-compat: an installed roles.json with the retired Companion keys loads clean, keys dropped", () => {
  const doc = shipped();
  doc.roles.civi.lessonPagePrefix = "design-lesson";
  doc.roles.civi.companionPrefix = "design-";
  doc.roles.harness.lessonPagePrefix = "lesson";
  const dir = makeTempDir("roles-legacy-");
  const path = `${dir}/roles.json`;
  nodeFs.writeFileSync(path, JSON.stringify(doc));
  const reg = loadRoles({ path });
  assert.equal(reg.degraded, false, reg.reason);
  for (const r of Object.values(reg.roles)) {
    assert.ok(!("lessonPagePrefix" in r) && !("companionPrefix" in r), "legacy keys never surface");
  }
  assert.match(validateRoles(doc).join("\n"), /unknown key "companionPrefix"/, "schema is strict");
});

test("the fallback literal equals roles.json", () => {
  assert.deepEqual(FALLBACK_ROLES, shipped());
});

test("matchRoleId: plain, namespaced, team-qualified and two-role names", () => {
  assert.equal(matchRoleId("jen"), "jen");
  assert.equal(matchRoleId(" JEN "), "jen");
  assert.equal(matchRoleId("playdreams:jen"), "jen");
  assert.equal(matchRoleId("jen-ui"), "jen");
  assert.equal(matchRoleId("dani@team"), "dani");
  assert.equal(matchRoleId("civi_2"), "civi");
  assert.equal(matchRoleId("civi.alt"), "civi");
  assert.equal(matchRoleId("jen-civi"), null, "a name that names two roles is nobody");
  assert.equal(matchRoleId("ui-jen"), null, "the role leads the name");
  assert.equal(matchRoleId("jenny"), null);
  assert.equal(matchRoleId(""), null);
  assert.equal(matchRoleId(undefined), null);
  assert.equal(matchRoleId("dev-2", { ids: trackIds() }), "dev");
  assert.equal(matchRoleId("dev", { ids: personaIds() }), null);
});

test("foreign cwd: resolves from import.meta.url, and loading spawns nothing", () => {
  const cwd = makeTempDir("roles-cwd-");
  const url = pathToFileURL(fileURLToPath(new URL("./roles.mjs", import.meta.url))).href;
  const spy = `
import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
const spawned = [];
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"])
  cp[k] = (...a) => { spawned.push(k); return {}; };
syncBuiltinESMExports();
const m = await import(${JSON.stringify(url)});
process.stdout.write(JSON.stringify({ ids: m.personaIds(), degraded: m.rolesDegraded(), spawned }));
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", spy], {
    windowsHide: true,
    cwd,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    ids: ["civi", "jen", "dani"],
    degraded: false,
    spawned: [],
  });
});
