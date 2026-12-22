// The Keys view (Keys plan 3.1, stage 3): every row carries its group, sub-section, winning layer
// and per-file assignments; the groups summary follows the pinned order with set / total, never
// counts PUBLISHER_ENV_FILE, and puts unregistered names under Custom Parameters. envPresence is
// { key, group, set } plus the missing names per group. Fake values only.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GROUP_IDS } from "../lib/env-groups.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { describeEnv, envMissing, envPresence } from "./env-settings-view.mjs";

const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

function home() {
  const root = makeTempDir("env-view-");
  const pub = join(makeTempDir("env-view-pub-"), ".env.publisher");
  writeFileSync(pub, "GEMINI_API_KEY=fake-gemini\n", { mode: 0o600 });
  writeFileSync(
    join(root, ".env"),
    `PUBLISHER_ENV_FILE=${pub}\nOPENAI_API_KEY=fake-openai\nGEMINI_API_KEY=fake-override\nMY_OWN_PARAM=x\nRUNCOMFY_API_KEY=fake-alias\n`,
  );
  return root;
}

test("every row carries group, sub, active and assignments", () => {
  const { view } = describeEnv(home(), { osEnv: { FIGMA_PAT: "fake-os" }, pathCtx: PATH_CTX });
  const by = Object.fromEntries(view.keys.map((k) => [k.key, k]));
  assert.deepEqual(
    [by.OPENAI_API_KEY.group, by.OPENAI_API_KEY.sub, by.OPENAI_API_KEY.active],
    ["ai", "Art", "project"],
  );
  assert.deepEqual(by.GEMINI_API_KEY.assignments, { project: true, publisher: true });
  assert.equal(by.GEMINI_API_KEY.active, "project", ".env wins over the publisher file");
  assert.equal(by.FIGMA_PAT.active, "os");
  assert.deepEqual(by.FIGMA_PAT.assignments, { project: false, publisher: false });
  assert.equal(by.GODOT_BIN.active, null);
  assert.equal(by.HARNESS_TELEMETRY.default, "on", "a default comes from the code's table");
  assert.equal(by.OPENAI_API_KEY.default, null, "a secret never carries one");
  assert.equal(
    by.UNITY_EDITOR,
    undefined,
    "a registered key that is not in .env.example is no row",
  );
  assert.equal(by.HARNESS_TELEMETRY_AUTOSEND, undefined, "deprecated telemetry flags are no rows");
  assert.equal(by.MY_OWN_PARAM.group, "custom");
  assert.equal(by.RUNCOMFY_API_KEY.group, "ai", "an alias shows under its canonical key's group");
  assert.equal(by.PUBLISHER_ENV_FILE.group, null, "files strip only");
});

test("rows follow .env.example order; a key it lacks but a file holds is a Custom Parameter", () => {
  const root = home();
  writeFileSync(
    join(root, ".env"),
    "HARNESS_TELEMETRY_COLLECTION=false\nZZ_MINE=1\nGODOT_BIN=/x\n",
  );
  const { view } = describeEnv(root, { osEnv: {}, pathCtx: PATH_CTX });
  const keys = view.keys.map((k) => k.key);
  assert.deepEqual(keys.slice(0, 4), [
    "PLAYDREAMS_MCP_TOKEN",
    "PLAYDREAMS_MCP_TOKEN_FILE",
    "PLAYDREAMS_TEMPLATES_URL",
    "HARNESS_TELEMETRY",
  ]);
  assert.ok(keys.indexOf("GODOT_BIN") < keys.indexOf("OPENAI_API_KEY"), "file order, not A-Z");
  const by = Object.fromEntries(view.keys.map((k) => [k.key, k]));
  assert.equal(by.HARNESS_TELEMETRY_COLLECTION.group, "custom", "still deletable, under Custom");
  assert.deepEqual(keys.slice(-2), ["HARNESS_TELEMETRY_COLLECTION", "ZZ_MINE"]);
});

test("the old maintainer and telemetry keys are rows only when a file really holds them", () => {
  const root = home();
  const old = ["HARNESS_TELEMETRY_AUTOSEND", "HARNESS_TELEMETRY_REPORT_KEY", "PD_ADMIN_KEY"];
  // Commented placeholders (an old template copied into .env) are no rows and no Advanced group.
  writeFileSync(join(root, ".env"), old.map((k) => `# ${k}=x\n#${k}=\n`).join(""));
  const quiet = describeEnv(root, { osEnv: {}, pathCtx: PATH_CTX }).view;
  for (const k of [...old, "HARNESS_TELEMETRY_COLLECTION"])
    assert.ok(!quiet.keys.some((r) => r.key === k), k);
  assert.ok(!quiet.groups.some((g) => /advanced/i.test(`${g.id} ${g.label}`)));
  writeFileSync(join(root, ".env"), "PD_ADMIN_KEY=fake-admin-value\n");
  const set = describeEnv(root, { osEnv: {}, pathCtx: PATH_CTX }).view;
  assert.equal(set.keys.find((r) => r.key === "PD_ADMIN_KEY").group, "custom");
});

test("the groups summary: pinned order, set / total, no PUBLISHER_ENV_FILE", () => {
  const { view } = describeEnv(home(), { osEnv: {}, pathCtx: PATH_CTX });
  assert.deepEqual(
    view.groups.map((g) => g.id),
    GROUP_IDS,
  );
  const custom = view.groups.find((g) => g.id === "custom");
  assert.deepEqual([custom.label, custom.set, custom.total], ["Custom Parameters", 1, 1]);
  const ai = view.groups.find((g) => g.id === "ai");
  // OPENAI_API_KEY, GEMINI_API_KEY, the alias row and RUNCOMFY_TOKEN (set through that alias)
  assert.equal(ai.set, 4);
  const rows = view.keys.filter((k) => k.group !== null).length;
  assert.equal(
    view.groups.reduce((n, g) => n + g.total, 0),
    rows,
  );
  assert.ok(!view.keys.some((k) => k.group === null && k.key !== "PUBLISHER_ENV_FILE"));
});

test("envPresence is { key, group, set } and envMissing lists unset required keys per group", () => {
  const root = home();
  const env = envPresence(root, { osEnv: {}, pathCtx: PATH_CTX });
  for (const e of env) assert.deepEqual(Object.keys(e).sort(), ["group", "key", "set"], e.key);
  assert.ok(!env.some((e) => e.key === "PUBLISHER_ENV_FILE"), "the strip key is no row");
  const missing = envMissing(root, {
    osEnv: {},
    pathCtx: PATH_CTX,
    required: ["OPENAI_API_KEY", "FIGMA_PAT", "GODOT_BIN"],
  });
  assert.deepEqual(missing, { engine: ["GODOT_BIN"], tools: ["FIGMA_PAT"] });
});

test("the share switches' default follows HARNESS_TELEMETRY: off, with the reason, when telemetry is off", () => {
  const off = makeTempDir("env-view-share-");
  writeFileSync(join(off, ".env"), "HARNESS_TELEMETRY=off\n");
  const by = (root, osEnv = {}) =>
    Object.fromEntries(
      describeEnv(root, { osEnv, pathCtx: PATH_CTX }).view.keys.map((k) => [k.key, k]),
    );
  // insights only: the lessons switch is no row while lesson sharing is paused (test below)
  for (const key of ["PLAYDREAMS_REPORT_INSIGHTS"]) {
    const row = by(off)[key];
    assert.equal(row.default, "off", key);
    assert.equal(row.defaultText, "off", key);
    assert.match(row.defaultNote, /HARNESS_TELEMETRY/, key);
    const os = by(makeTempDir("env-view-share-os-"), { HARNESS_TELEMETRY: "none" })[key];
    assert.equal(os.default, "off", `${key}: an OS-level none counts too`);
    const on = by(makeTempDir("env-view-share-on-"))[key];
    assert.equal(on.default, "on", key);
    assert.equal(on.defaultNote, undefined, key);
  }
});
test("lesson sharing paused: the Keys view has no lessons row, even when the file sets it", () => {
  const root = makeTempDir("env-view-paused-");
  writeFileSync(join(root, ".env"), "PLAYDREAMS_SHARE_LESSONS=on\n");
  const keys = describeEnv(root, { osEnv: {}, pathCtx: PATH_CTX }).view.keys.map((k) => k.key);
  assert.ok(!keys.includes("PLAYDREAMS_SHARE_LESSONS"), "hidden");
  assert.ok(keys.includes("PLAYDREAMS_REPORT_INSIGHTS"), "insights stays");
  const env = envPresence(root, { osEnv: {}, pathCtx: PATH_CTX }).map((e) => e.key);
  assert.ok(!env.includes("PLAYDREAMS_SHARE_LESSONS"), "studio_settings_get lists it nowhere");
});
