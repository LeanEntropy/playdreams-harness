// @policy-test
// X0 (plan 2026-11-20 §2 rule 14): the Studio chat can do everything the page can. The page's
// surface is read from its shipped sources, never a hand list: every data-action value, every
// <button>/<select>/<input>/<textarea> (each carries data-action or data-local), every write the
// page sends, and every key the Settings page can change. Each must map to a registry tool under
// the same rules (studio-parity.mjs), or be exempt with a reason.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { describeLimits, describeModelBudgets } from "../budget-settings.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { catalogueModels } from "../model-budget-catalogue.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { ACTIONS } from "./action-registry.mjs";
import { validateArgs } from "./action-schema.mjs";
import { FOLDERS_KEY, settingKind, VIDEO_KEY } from "./actions-studio-settings.mjs";
import { PAGE_ACTIONS } from "./studio-parity.mjs";
import { parityProblems, ruleProblems } from "./studio-parity-rules.mjs";
import { scanPage } from "./studio-parity-scan.mjs";

const SCRIPTS = join(HARNESS_ROOT, ".playdreams", "scripts");
const SHELLS = ["sprite-studio-shell.mjs", "sprite-studio-shell-session.mjs", "studio-nav.mjs"];
const CHAR_CLIENT = join(HARNESS_ROOT, ".playdreams", "studio-plugins", "characters", "client");

function pageSources() {
  const dir = join(SCRIPTS, "sprite-studio-assets");
  const files = readdirSync(dir).filter((f) => /\.js$/.test(f) && !f.includes(".test."));
  const out = files.map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
  for (const file of SHELLS) out.push({ file, text: readFileSync(join(SCRIPTS, file), "utf8") });
  // The 3D Character Studio page ships from its plugin folder (STOCK/client).
  for (const file of readdirSync(CHAR_CLIENT).filter((f) => /\.js$/.test(f)))
    out.push({
      file: `characters/${file}`,
      text: readFileSync(join(CHAR_CLIENT, file), "utf8"),
      plugin: "characters",
    });
  return out;
}

function settingsKeys() {
  const root = makeTempDir("x0-parity-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), "{}\n");
  const limits = describeLimits(root, {}).map((l) => l.key);
  const models = describeModelBudgets(root, {}, catalogueModels(), new Date()).map((m) => m.key);
  return [...limits, ...models, VIDEO_KEY, FOLDERS_KEY];
}

test("every page action, control, write and Settings key has a tool under the same rules", () => {
  const scan = scanPage(pageSources());
  assert.ok(scan.writes.length > 20, "the scan found the page's writes");
  assert.ok(scan.controls.length > 100, "the scan found the page's controls");
  const problems = parityProblems({
    scan,
    actions: ACTIONS,
    settingsKeys: settingsKeys(),
    settingKind,
  });
  assert.deepEqual(problems, []);
});

test("the scan reads writes, keyed calls, confirms and unmarked controls", () => {
  // Page source text: `#{` stands for a template placeholder's opening.
  const text = [
    'apiFetch(`sprite/#{a}/x`, { method: "POST", body: { confirmInBuild: true }, keyed: true });',
    'apiFetch("gallery", {});',
    'const ROUTE = "/api/settings/budget"; call(ROUTE, { body: {} });',
    "apiMutate(page, `sheet/#{c}/#{a}`);",
    'fetch(somewhere, { method: "POST" });',
    '`<button type="button" id="x">X</button><input data-local="zoom" value="#{a > b ? 1 : 2}">`',
  ]
    .join("\n")
    .replaceAll("#{", "$" + "{");
  const s = scanPage([{ file: "fake.js", text }]);
  assert.deepEqual(
    s.writes.map((w) => [w.route, w.keyed, w.confirm]),
    [
      ["POST sprite/:p/x", true, true],
      ["POST /api/settings/budget", false, false],
      ["POST sheet/:p/:p", false, false],
    ],
  );
  assert.deepEqual(
    s.unresolved.map((u) => u.arg),
    ["somewhere"],
  );
  assert.deepEqual(
    s.controls.map((c) => [c.tag, c.marked]),
    [
      ["button", false],
      ["input", true],
    ],
  );
});

test("a plugin page's leaf routes, appended queries and route variables resolve", () => {
  const text = [
    'const post = (route, body) => api("plugin/characters/" + route, { method: "POST", body });',
    'post("job-status", key);',
    'api("plugin/characters/sockets?" + params, { method: "POST", body });',
    'const url = "plugin/characters/events?" + params + "&clip=" + i;',
    'apiFetch(url, { method: "POST", body });',
    'const url2 = makeUrl(); apiFetch(url2, { method: "POST" });',
  ].join("\n");
  const s = scanPage([{ file: "x.js", text, plugin: "characters" }]);
  assert.deepEqual(
    s.writes.map((w) => w.route),
    [
      "POST plugin/characters/job-status",
      "POST plugin/characters/sockets",
      "POST plugin/characters/events",
    ],
  );
  assert.deepEqual(
    s.unresolved.map((u) => u.arg),
    ['"plugin/characters/" + route', "url2"],
  );
});

test("the registry accepts every char_draft kind and char_job action the page has", () => {
  const SHA = "a".repeat(64);
  const pins = { rev: "r0-legacy", model: SHA, mask: SHA, uvHash: SHA };
  const job = ACTIONS.find((a) => a.name === "char_job").schema;
  const draft = ACTIONS.find((a) => a.name === "char_draft").schema;
  const events = { clipHash: `sha256:${SHA}`, events: [{ name: "footL", seconds: 0.1 }] };
  const ok = [
    [job, { id: "fox", action: "bake_tint", params: { ...pins, outfitRev: SHA } }],
    [job, { id: "fox", action: "render", params: pins }],
    [
      job,
      { id: "fox", action: "edit_rig", params: { ...pins, edit: { op: "remove", from: "A" } } },
    ],
    [job, { id: "fox", action: "split_parts", params: { ...pins, labelsSha: `sha256:${SHA}` } }],
    [
      draft,
      { id: "fox", kind: "sockets", payload: { rev: "r0", sha: SHA, previous: `sha256:${SHA}` } },
    ],
    [draft, { id: "fox", kind: "events", payload: { rev: "r0", clip: 0, record: events } }],
    [draft, { id: "fox", kind: "rig-map", payload: { rev: "r0-legacy", previous: "", map: {} } }],
  ];
  for (const [schema, args] of ok)
    assert.deepEqual(validateArgs(schema, args), [], args.action ?? args.kind);
});

test("a missing mapping, an unknown tool or a rule mismatch fails", () => {
  const scan = {
    actions: new Map([["studio_mystery", ["x.js:1"]]]),
    writes: [{ route: "POST sprite/save", keyed: true, confirm: false, file: "x.js", line: 2 }],
    controls: [{ file: "x.js", line: 3, tag: "select", marked: false }],
    unresolved: [],
  };
  const manifest = [
    { id: "POST sprite/save", route: "POST sprite/save", tool: "studio_sprite_save", rules: [] },
  ];
  const p = parityProblems({ scan, actions: ACTIONS, manifest }).join("\n");
  assert.match(p, /data-action="studio_mystery".*no PAGE_ACTIONS entry/);
  assert.match(p, /sends the page key but its entry declares no pageKey/);
  assert.match(p, /writes a checkout but the page entry declares no editTarget/);
  assert.match(p, /<select> carries neither data-action nor data-local/);
  const ghost = [{ id: "a", action: "a", tool: "art_nothing", rules: [] }];
  assert.match(
    parityProblems({
      scan: { ...scan, actions: new Map() },
      actions: ACTIONS,
      manifest: ghost,
    }).join("\n"),
    /art_nothing, which the action registry does not have/,
  );
});

test("an edit-target write needs a workdir tool; a page confirm needs a confirm or an owner ask", () => {
  const read = { name: "studio_x", scope: "read", schema: { properties: {} } };
  assert.match(ruleProblems({ id: "w", rules: ["editTarget"] }, read).join(), /takes no workdir/);
  assert.match(
    ruleProblems({ id: "c", rules: ["confirm"] }, read).join(),
    /no confirm argument or owner ask/,
  );
  const asks = { ...read, schema: { properties: { confirm_ask_id: {} } } };
  assert.deepEqual(ruleProblems({ id: "c", rules: ["confirm", "pageKey"] }, asks), []);
  const settings = ACTIONS.find((a) => a.name === "studio_settings_set");
  const page = PAGE_ACTIONS.find((e) => e.route === "POST /api/settings/budget");
  assert.deepEqual(ruleProblems(page, settings), []);
});

test("every sprite tool is a write that requires workdir", () => {
  const names = [
    "studio_sprite_open",
    "studio_sprite_adopt",
    "studio_sprite_save",
    "studio_sprite_add_state",
    "studio_sprite_resample",
    "studio_sprite_export",
  ];
  for (const n of names) {
    const e = ACTIONS.find((a) => a.name === n);
    assert.ok(e, n);
    assert.equal(e.scope, "write", n);
  }
});

test("every Keys entry is exempt with the 'open the Keys page' rule; none names a tool", () => {
  const keys = PAGE_ACTIONS.filter((e) => e.page === "keys");
  assert.deepEqual(keys.map((e) => e.id).sort(), [
    "POST /api/settings/env",
    "POST /api/settings/pd-signin",
    "env_settings",
  ]);
  for (const e of keys) {
    assert.equal(e.tool ?? null, null, `${e.id} has no tool`);
    assert.match(e.exempt, /the chat path is "open the Keys page"/, e.id);
  }
  // The Keys page's own sources: every control is env_settings, a navigation or page-local.
  const src = pageSources().filter((f) => /^keys(-[a-z]+)*\.js$/.test(f.file));
  assert.ok(src.length >= 4, "the Keys modules are scanned");
  const scan = scanPage(src);
  assert.deepEqual([...scan.actions.keys()].sort(), ["env_settings", "studio_navigate"]);
});
