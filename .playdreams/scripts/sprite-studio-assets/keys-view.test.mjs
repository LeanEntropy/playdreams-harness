// The Keys page, page side (Keys plan 4.1-4.4; compact rework 2026-12-08): the PlayDreams key in its
// own card, groups in .env.example order, folded but for PlayDreams, a filter that unfolds matches,
// one dense row per key (NAME, server-masked value + source, a ⋮ menu of actions; no reveal, no
// copy; the inline Add, Get a key and row order: keys-row-add.test.mjs), defaults faded, disabled lines muted with Enable, + New for a custom parameter, a delete
// confirm that counts duplicates, a visible locked state; no
// input ever carries a value attribute, every value input and display text sits in a
// data-pd-secret node, nothing logs, and studio_state learns only route, open groups and editable.
// A tab capture blanks secret nodes; the chat's secret-shape guard keeps the draft.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fetchDisplay, initialOpen, nameProblem, saveNote } from "./keys-edit.js";
import { addLabel, statusOf, targetsOf } from "./keys-row-view.js";
import { keysPageState, renderKeysPage, renderSubnav } from "./keys-view.js";

const CANARY = "pdcanary_page_44d1";
const row = (key, over = {}) => ({
  key,
  class: "project",
  secret: false,
  kind: "path",
  clientExposed: false,
  description: `About ${key}.`,
  group: "engine",
  sub: "Godot",
  active: null,
  canonical: key,
  lines: { project: 0, publisher: 0 },
  assignments: { project: false, publisher: false },
  ...over,
});
const at = (file) => ({
  lines: { project: file === "project" ? 1 : 0, publisher: file === "publisher" ? 1 : 0 },
  assignments: { project: file === "project", publisher: file === "publisher" },
});
const view = {
  files: [
    { id: "project", declared: true, present: true, ok: true, code: null },
    { id: "publisher", declared: true, present: true, ok: true, code: null },
  ],
  keys: [
    row("PLAYDREAMS_MCP_TOKEN", { group: "playdreams", sub: "", secret: true, class: "machine" }),
    row("PLAYDREAMS_MCP_TOKEN_FILE", { group: "playdreams", sub: "", class: "machine" }),
    row("HARNESS_TELEMETRY", { group: "playdreams", sub: "", kind: "token", default: "on" }),
    row("ELEVEN_LABS_KEY", {
      group: "ai",
      sub: "Audio",
      class: "publisher",
      secret: true,
      kind: "token",
      disabled: { project: 1, publisher: 0 },
    }),
    row("GODOT_BIN", { active: "project", ...at("project") }),
    row("JAVA_HOME", { sub: "Android", class: "machine", active: "os" }),
    row("OPENAI_API_KEY", {
      group: "ai",
      sub: "Art",
      class: "publisher",
      secret: true,
      kind: "token",
      active: "project",
      lines: { project: 3, publisher: 1 },
      assignments: { project: true, publisher: true },
    }),
    row("RUNCOMFY_API_KEY", {
      group: "ai",
      sub: "Art",
      canonical: "RUNCOMFY_TOKEN",
      secret: true,
      ...at("project"),
      active: "project",
    }),
    row("VITE_THING", {
      group: "custom",
      sub: "",
      class: "unclassified",
      secret: true,
      clientExposed: true,
      active: "project",
      ...at("project"),
    }),
  ],
  groups: [
    { id: "playdreams", label: "PlayDreams" },
    { id: "engine", label: "Engine" },
    { id: "platforms", label: "App stores" },
    { id: "ai", label: "AI models" },
    { id: "civcharts", label: "CivCharts" },
    { id: "services", label: "Studio accounts" },
    { id: "tools", label: "Other tools" },
    { id: "custom", label: "Custom Parameters" },
  ],
  missing: { ai: ["OPENAI_API_KEY"] },
  version: { project: "v1", publisher: "v2" },
};
const open = Object.fromEntries(view.groups.map((g) => [g.id, true]));
const states = [
  { canEdit: true, open },
  { canEdit: false, open },
  { canEdit: true, open, editing: { key: "OPENAI_API_KEY", file: "publisher" } },
  { canEdit: true, open, editing: { key: "GODOT_BIN", file: "project" } },
  { canEdit: true, open, deleting: { key: "OPENAI_API_KEY", file: "project" } },
  { canEdit: true, open, setupPath: `D:/${CANARY}/.env.publisher` },
];
const unlinked = {
  ...view,
  files: [view.files[0], { id: "publisher", declared: false, ok: false }],
};
const summaries = (html) => [...html.matchAll(/<summary[^>]*><b>([^<]+)<\/b>/g)].map((m) => m[1]);

const rowOf = (html, key) =>
  new RegExp(
    `<div class="kp-row[^"]*" data-env-key="${key}"[\\s\\S]*?(?=<div class="kp-row|<div class="kp-sub|</details>\\s*(<details|</div>|$))`,
  ).exec(html)[0];

test("the PlayDreams key card comes first; groups follow in order, empty ones hidden", () => {
  const { open: first } = initialOpen("", view, null);
  const html = renderKeysPage(view, { canEdit: true, open: first });
  const card = /<section class="kp-card"[\s\S]*?<\/section>/.exec(html)[0];
  assert.ok(html.indexOf("kp-card") < html.indexOf("kp-group"), "the card is above the groups");
  assert.match(card, /data-env-key="PLAYDREAMS_MCP_TOKEN"/);
  assert.match(
    card,
    /<details class="kp-adv"><summary data-local="keys-fold">Advanced<\/summary><div class="kp-row" data-env-key="PLAYDREAMS_MCP_TOKEN_FILE"/,
  );
  assert.deepEqual(summaries(html), ["PlayDreams", "Engine", "AI models", "Custom Parameters"]);
  assert.match(html, /<details class="kp-group" id="playdreams" data-group="playdreams" open>/);
  assert.match(html, /<details class="kp-group" id="ai" data-group="ai">/);
  assert.match(
    html,
    /id="ai"[^>]*><summary[^>]*><b>AI models<\/b> <span class="kp-count">2\/3<\/span> <span class="kp-dot"/,
  );
  assert.equal(
    (html.match(/data-env-key="PLAYDREAMS_MCP_TOKEN"/g) ?? []).length,
    1,
    "only in the card",
  );
  assert.match(html, /<span class="kp-total">9 keys · 5 set<\/span>/);
  assert.doesNotMatch(html, /data-env-key="PUBLISHER_ENV_FILE"/);
  assert.match(html, /kp-subnav[\s\S]*General[\s\S]*Keys/, "the General · Keys strip");
  const deep = initialOpen("#env-OPENAI_API_KEY", view, { playdreams: false });
  assert.deepEqual(
    [deep.filter, deep.open.ai, deep.open.playdreams],
    ["OPENAI_API_KEY", true, false],
  );
  assert.equal(initialOpen("#engine", view, null).open.engine, true);
});

test("the filter unfolds matching groups and hides the rest", () => {
  const html = renderKeysPage(view, { canEdit: true, open: {}, filter: "godot" });
  assert.deepEqual(summaries(html), ["Engine"]);
  assert.match(html, /id="engine" data-group="engine" open>/);
});

test("rows: value + source, defaults muted, disabled muted, actions only in the ⋮ menu", () => {
  const display = {
    project: { GODOT_BIN: "C:/g.exe", OPENAI_API_KEY: "********WXyz" },
    publisher: { OPENAI_API_KEY: "************" },
    disabled: { project: { ELEVEN_LABS_KEY: "********Ab12" }, publisher: {} },
  };
  const html = renderKeysPage(view, { canEdit: true, open, display });
  const openai = rowOf(html, "OPENAI_API_KEY");
  assert.match(openai, /<code class="kp-key">OPENAI_API_KEY<\/code>/);
  assert.match(
    openai,
    /<code class="st-env-val" data-pd-secret>\*{8}WXyz<\/code><span class="kp-src" title="Active from \.env">\.env<\/span>/,
  );
  assert.match(openai, /publisher · \.env wins/, "a shadowed file says who wins");
  assert.match(
    openai,
    /<details class="kp-more"><summary data-local="keys-menu" aria-label="Actions for OPENAI_API_KEY"/,
  );
  assert.equal(
    (openai.match(/data-keys-delete="1"/g) ?? []).length,
    2,
    "Delete per file, in the menu",
  );
  assert.equal((openai.match(/data-keys-disable="1"/g) ?? []).length, 2, "Disable per file");
  assert.equal(
    statusOf(
      view.keys.find((k) => k.key === "OPENAI_API_KEY"),
      "publisher",
    ),
    "set here, but .env wins",
  );
  const tele = rowOf(html, "HARNESS_TELEMETRY");
  assert.match(
    tele,
    /<span class="kp-default"[^>]*>on <span class="kp-default-tag">default<\/span>/,
  );
  const eleven = rowOf(html, "ELEVEN_LABS_KEY");
  assert.match(eleven, /class="kp-row kp-row-off"/);
  assert.match(
    eleven,
    /<code class="st-env-val kp-off" data-pd-secret>\*{8}Ab12<\/code><span class="kp-src kp-src-off"[^>]*>disabled · \.env/,
  );
  assert.match(
    eleven,
    /data-keys-enable="1" data-key="ELEVEN_LABS_KEY" data-file="project">Enable in \.env/,
  );
  assert.doesNotMatch(eleven, /Add to \.env/, "a disabled key offers Enable, not a second line");
  const file = rowOf(html, "PLAYDREAMS_MCP_TOKEN_FILE");
  assert.match(file, /<div class="kp-val"><\/div>/, "unset, no default: empty");
  const java = rowOf(html, "JAVA_HOME");
  assert.match(java, /set in the OS environment/);
  assert.match(java, /Add to \.env/);
  assert.doesNotMatch(java, /data-keys-delete/, "nothing to delete in a read-only layer");
  assert.deepEqual(targetsOf(view.keys[0], true), ["project"], "a machine key goes to .env only");
  assert.equal(
    addLabel(
      view.keys.find((k) => k.key === "OPENAI_API_KEY"),
      "publisher",
    ),
    "Add to publisher file (won't take effect: .env wins)",
  );
  const vite = rowOf(html, "VITE_THING");
  assert.match(vite, /ships in client JavaScript/);
  assert.doesNotMatch(vite, /data-keys-edit/, "a client-prefixed line: Delete only");
  assert.match(rowOf(html, "RUNCOMFY_API_KEY"), /deprecated name: rename it to RUNCOMFY_TOKEN/);
  for (const banned of [/reveal/i, /copy/i, /data-keys-show/, /navigator\.clipboard/])
    assert.doesNotMatch(html, banned, "no reveal and no copy control");
  const confirm = renderKeysPage(view, states[4]);
  assert.match(confirm, /Delete OPENAI_API_KEY from \.env\? …and 2 more lines of it/);
});

test("+ New opens the add form; names are checked like the server", () => {
  const closed = renderKeysPage(view, { canEdit: true, open });
  assert.match(
    closed,
    /<button class="btn" type="button" id="kp-new" data-local="keys-new">\+ New<\/button>/,
  );
  assert.doesNotMatch(closed, /id="kp-add"/);
  const html = renderKeysPage(view, { canEdit: true, open, adding: true });
  assert.match(html, /id="kp-add"[^>]*data-action="env_settings">Add parameter/);
  assert.match(
    html,
    /<select id="kp-add-file"[^>]*><option value="project">\.env<\/option><option value="publisher">/,
  );
  assert.equal(nameProblem("MY_KEY"), "");
  assert.match(nameProblem("my key"), /A-Z/);
  assert.match(nameProblem("VITE_KEY"), /client JavaScript/);
  assert.doesNotMatch(
    renderKeysPage(view, { canEdit: false, open, adding: true }),
    /kp-add|kp-new/,
  );
});

test("locked: a visible banner names the one action that unlocks; no edit controls", () => {
  const html = renderKeysPage(view, { canEdit: false, open });
  assert.match(html, /Editing is locked in this tab\. Run \/playdreams-keys in Claude Code/);
  assert.doesNotMatch(
    html,
    /data-keys-(edit|delete|save|disable|enable)|<input type="password"|kp-more/,
  );
  assert.match(html, /kp-src/, "rows still show where a key is set");
});

test("no input carries a value attribute; value inputs and display text are data-pd-secret", () => {
  for (const s of states) {
    const html = renderKeysPage(s.setupPath ? unlinked : view, s);
    for (const tag of html.match(/<(input|select)\b[^>]*>/g) ?? []) {
      assert.doesNotMatch(tag, /\svalue=/, tag);
      if (/kp-mask|st-env-input|setup-path/.test(tag)) assert.match(tag, /data-pd-secret/, tag);
      assert.match(tag, /data-(action|local)=/, "every control is marked for parity");
    }
    for (const tag of html.match(/<button\b[^>]*>/g) ?? [])
      assert.match(tag, /data-(action|local)=/, tag);
    assert.ok(!html.includes(CANARY), "the typed set-up path is never rendered");
  }
  const edit = renderKeysPage(view, states[2]);
  assert.match(
    edit,
    /type="text" class="st-env-input kp-mask" name="pd-value" autocomplete="off" [^>]*data-pd-secret/,
  );
  assert.match(edit, /New value for OPENAI_API_KEY in publisher file/);
  const display = { project: { GODOT_BIN: "C:/g<b>.exe", OPENAI_API_KEY: "********WXyz" } };
  const shown = renderKeysPage(view, { canEdit: true, open, display });
  assert.match(shown, /<code class="st-env-val" data-pd-secret>C:\/g&lt;b&gt;\.exe<\/code>/);
  assert.match(shown, /<code class="st-env-val" data-pd-secret>\*{8}WXyz<\/code>/);
  assert.match(
    renderKeysPage(unlinked, states[5]),
    /Create or link the publisher file at the path above\?/,
  );
});

test("no key input invites a password manager: never type=password, ignore attributes, neutral names", () => {
  const IGNORE = [
    'autocomplete="off"',
    'autocorrect="off"',
    'autocapitalize="off"',
    'spellcheck="false"',
    "data-1p-ignore",
    'data-lpignore="true"',
    "data-bwignore",
    'data-form-type="other"',
  ];
  const cases = [
    [view, { canEdit: true, open, editing: { key: "PLAYDREAMS_MCP_TOKEN", file: "project" } }],
    [view, { canEdit: true, open, editing: { key: "OPENAI_API_KEY", file: "publisher" } }],
    [view, { canEdit: true, open, editing: { key: "GODOT_BIN", file: "project" } }],
    [view, { canEdit: true, open, adding: true }],
    [view, { canEdit: true, open, renaming: { key: "VITE_THING", file: "project" } }],
    [unlinked, { canEdit: true, open }],
  ];
  let secrets = 0;
  for (const [v, s] of cases) {
    const html = renderKeysPage(v, s);
    assert.doesNotMatch(html, /type="password"|new-password|<form\b/);
    const inputs = (html.match(/<input\b[^>]*>/g) ?? []).filter((t) => !/type="search"/.test(t));
    assert.ok(inputs.length > 0, JSON.stringify(s));
    for (const tag of inputs) {
      assert.match(tag, /type="text"/, tag);
      for (const a of IGNORE) assert.ok(tag.includes(a), `${a} missing on ${tag}`);
      const names = [...tag.matchAll(/\s(?:name|id)="([^"]*)"/g)].map((m) => m[1]);
      assert.ok(names.length > 0, tag);
      for (const n of names) assert.doesNotMatch(n, /pass|pwd|secret|token|key/i, tag);
      if (tag.includes("data-pd-secret") && /pd-value/.test(tag)) secrets++;
    }
  }
  assert.ok(secrets >= 3, "the set, edit and + New value inputs are all covered");
  const masked = (html) => (html.match(/<input\b[^>]*kp-mask[^>]*>/g) ?? []).length;
  assert.equal(masked(renderKeysPage(view, cases[0][1])), 1, "the PlayDreams key input is masked");
  assert.equal(masked(renderKeysPage(view, cases[3][1])), 1, "the + New value input is masked");
  assert.equal(masked(renderKeysPage(view, cases[2][1])), 0, "a path editor shows what is typed");
  const css = readFileSync(new URL("./sprite-studio-settings.css", import.meta.url), "utf8");
  assert.match(css, /input\.kp-mask\{-webkit-text-security:disc\}/);
});

test("studio_state learns route, open groups and editable only", () => {
  const s = {
    canEdit: true,
    open: { ai: true, engine: false },
    filter: "x",
    display: { project: { A: "********WXyz" } },
  };
  assert.deepEqual(keysPageState(s), { route: "keys", open: ["ai"], editable: true });
  assert.match(renderSubnav("settings"), /class="nav-item active" href="\/art-studio\/settings"/);
});

test("the display is fetched keyed, only by an editable tab; saves name reconnects and rebuilds", async () => {
  const calls = [];
  const call = async (route, opts) => {
    calls.push([route, opts]);
    return { display: { project: { A: "********WXyz" } } };
  };
  assert.equal(await fetchDisplay(call, false), null, "a locked tab never asks");
  assert.equal(calls.length, 0);
  assert.deepEqual(await fetchDisplay(call, true), { project: { A: "********WXyz" } });
  assert.deepEqual(calls[0], ["/api/settings/env", { body: { display: true }, keyed: true }]);
  assert.equal(await fetchDisplay(async () => Promise.reject(new Error("x")), true), null);
  const src = readFileSync(new URL("./keys-edit.js", import.meta.url), "utf8");
  assert.ok(
    (src.match(/await fetchDisplay\(/g) ?? []).length >= 3,
    "load, a save and set-up refetch",
  );
  assert.equal(
    saveNote({ restart: ["x"], recompose: ["framelink-figma"], duplicates: ["K"] }).startsWith(
      "Saved. K also appear",
    ),
    true,
  );
});

test("the Keys modules never log or report row content to studio_state", () => {
  for (const f of [
    "keys.js",
    "keys-edit.js",
    "keys-view.js",
    "keys-row-view.js",
    "studio-call.js",
    "studio-chat-secret.js",
  ]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /console\./, f);
    assert.doesNotMatch(
      src,
      /studio-ui\.js|studio-reducer\.js/,
      `${f} reports nothing to studio_state`,
    );
  }
});

test("the insights switch is a row beside telemetry, default on, recommending on", async () => {
  const { entryOf, loadDescriptions } = await import("../lib/env-catalogue.mjs");
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const descriptions = loadDescriptions([repo]);
  const keys = ["HARNESS_TELEMETRY", "PLAYDREAMS_REPORT_INSIGHTS"];
  const share = {
    ...view,
    keys: keys.map((k) => row(k, { ...entryOf(k, descriptions), group: "playdreams", sub: "" })),
  };
  const html = renderKeysPage(share, { canEdit: true, open });
  const at = keys.map((k) => html.indexOf(`data-env-key="${k}"`));
  assert.ok(at[0] > 0 && at[1] > at[0], "telemetry, then insights");
  const r = rowOf(html, "PLAYDREAMS_REPORT_INSIGHTS");
  assert.match(r, /<span class="kp-default"[^>]*>on <span class="kp-default-tag">default<\/span>/);
  assert.match(r, /Recommended: on/);
  assert.match(r, /get harness bugs fixed/);
  assert.doesNotMatch(
    rowOf(html, "HARNESS_TELEMETRY"),
    /Recommended/,
    "telemetry keeps its wording",
  );
});

test("an inherited default shows its short reason beside it", () => {
  const share = {
    ...view,
    keys: [
      row("PLAYDREAMS_REPORT_INSIGHTS", {
        group: "playdreams",
        sub: "",
        kind: "bool",
        default: "off",
        defaultText: "off",
        defaultNote: "because HARNESS_TELEMETRY is off",
      }),
    ],
  };
  const html = renderKeysPage(share, { canEdit: true, open });
  const r = rowOf(html, "PLAYDREAMS_REPORT_INSIGHTS");
  assert.match(r, /off <span class="kp-default-tag">default<\/span>/);
  assert.match(r, /<span class="kp-default-note">because HARNESS_TELEMETRY is off<\/span>/);
});

test("the insights switch carries a one-line hint under its name, wrapped, never truncated", async () => {
  const { entryOf, INSIGHTS_HINT } = await import("../lib/env-catalogue.mjs");
  assert.equal(
    INSIGHTS_HINT,
    "Reports harness bugs and technical problems automatically. Your game's files are never sent.",
  );
  const e = entryOf("PLAYDREAMS_REPORT_INSIGHTS");
  assert.equal(e.hint, INSIGHTS_HINT);
  assert.equal(entryOf("HARNESS_TELEMETRY").hint, undefined, "only keys with a hint carry one");
  const share = { ...view, keys: [row(e.key, { ...e, group: "playdreams", sub: "" })] };
  const r = rowOf(renderKeysPage(share, { canEdit: true, open }), e.key);
  assert.match(
    r,
    /<span class="kp-hint">Reports harness bugs and technical problems automatically\./,
  );
  const css = readFileSync(new URL("./sprite-studio-settings.css", import.meta.url), "utf8");
  assert.match(css, /\.kp-hint\{[^}]*white-space:normal/);
});
