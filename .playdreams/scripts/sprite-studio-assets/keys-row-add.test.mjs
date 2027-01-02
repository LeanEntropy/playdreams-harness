// The Keys page's second round (2026-12-08): an inline Add on every undefined row (the same set flow
// as the ⋮ menu's Add), defined rows keep the ⋮ menu; a "Get a key" link on an undefined secret that
// has a provider page; the code's default faded and written by kind; and inside each sub-section the
// defined rows (set, set elsewhere, disabled) first, then the undefined ones, each in file order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addButton, addTarget, isDefined, renderRow } from "./keys-row-view.js";
import { orderRows, renderKeysPage } from "./keys-view.js";

const row = (key, over = {}) => ({
  key,
  class: "project",
  secret: false,
  kind: "token",
  clientExposed: false,
  description: `About ${key}.`,
  group: "ai",
  sub: "Art",
  active: null,
  canonical: key,
  lines: { project: 0, publisher: 0 },
  assignments: { project: false, publisher: false },
  disabled: { project: 0, publisher: 0 },
  ...over,
});
const inEnv = {
  active: "project",
  lines: { project: 1, publisher: 0 },
  assignments: { project: true, publisher: false },
};
const ctx = { canEdit: true, pubReady: false };

test("an undefined row gets an inline Add into the same edit flow; a defined row keeps the ⋮ menu", () => {
  const gemini = row("GEMINI_API_KEY", {
    secret: true,
    keyUrl: "https://aistudio.google.com/apikey",
  });
  const html = renderRow(gemini, ctx);
  assert.match(
    html,
    /<div class="kp-act"><button class="btn kp-add-btn" type="button" data-local="keys-edit" data-keys-edit="1" data-key="GEMINI_API_KEY" data-file="project" title="Add to \.env">Add<\/button><span class="kp-more-gap"><\/span><\/div>/,
  );
  assert.doesNotMatch(html, /class="kp-more"/, "one target: the Add is the only action");
  const set = renderRow(row("OPENAI_API_KEY", { secret: true, ...inEnv }), ctx);
  assert.doesNotMatch(set, /kp-add-btn/);
  assert.match(
    set,
    /<details class="kp-more">[\s\S]*Edit in \.env[\s\S]*Disable in \.env[\s\S]*Delete from \.env/,
  );
  assert.equal(addButton(gemini, { canEdit: false }), "", "a locked tab has no Add");
});

test("with a linked publisher file a publisher key adds there; the menu offers the other file", () => {
  const pubKey = row("TRIPO_API_KEY", { class: "publisher", secret: true });
  assert.equal(addTarget(pubKey, true), "publisher");
  assert.equal(addTarget(pubKey, false), "project");
  assert.equal(addTarget(row("GODOT_BIN", { class: "machine" }), true), "project");
  const html = renderRow(pubKey, { canEdit: true, pubReady: true });
  assert.match(
    html,
    /data-key="TRIPO_API_KEY" data-file="publisher" title="Add to publisher file">Add</,
  );
  assert.match(html, /<div class="kp-menu" role="menu">[\s\S]*>Add to \.env<\/button><\/div>/);
  assert.doesNotMatch(html, /role="menu">[\s\S]*Add to publisher file<\/button>/);
});

test("Get a key: an undefined secret with a provider page links it in a new tab; nothing else does", () => {
  const url = "https://platform.openai.com/api-keys";
  const unset = renderRow(row("OPENAI_API_KEY", { secret: true, keyUrl: url }), ctx);
  assert.match(
    unset,
    /<a class="kp-getkey" href="https:\/\/platform\.openai\.com\/api-keys" target="_blank" rel="noopener noreferrer"[^>]*>Get a key<\/a>/,
  );
  const set = renderRow(row("OPENAI_API_KEY", { secret: true, keyUrl: url, ...inEnv }), ctx);
  assert.doesNotMatch(set, /kp-getkey/, "a set key needs no link");
  assert.doesNotMatch(
    renderRow(row("PLAYDREAMS_MCP_TOKEN", { secret: true, keyUrl: null }), ctx),
    /kp-getkey/,
  );
  const locked = renderRow(row("OPENAI_API_KEY", { secret: true, keyUrl: url }), {
    canEdit: false,
  });
  assert.match(locked, /kp-getkey/, "the link is no edit control: a locked tab shows it too");
});

test("a default shows faded and written by kind; a set value replaces it", () => {
  const usd = row("SPRITE_STUDIO_MAX_USD_PER_DAY", {
    kind: "number",
    default: "25",
    defaultText: "$25.00",
  });
  assert.match(
    renderRow(usd, ctx),
    /<span class="kp-default"[^>]*>\$25\.00 <span class="kp-default-tag">default<\/span><\/span>/,
  );
  const flag = row("JEN_FIGMA_ENABLED", { kind: "bool", default: "false", defaultText: "off" });
  assert.match(renderRow(flag, ctx), /kp-default"[^>]*>off </);
  const display = { project: { SPRITE_STUDIO_MAX_USD_PER_DAY: "3" } };
  const set = renderRow({ ...usd, ...inEnv }, { ...ctx, display });
  assert.doesNotMatch(set, /kp-default/);
  assert.match(set, /<code class="st-env-val" data-pd-secret>3<\/code>/);
});

test("defined rows first inside each sub-section, each part in file order; sub headers stay", () => {
  const rows = [
    row("A1", { sub: "Art" }),
    row("A2", { sub: "Art", ...inEnv }),
    row("A3", { sub: "Art", disabled: { project: 1, publisher: 0 } }),
    row("A4", { sub: "Art" }),
    row("A5", { sub: "Art", active: "os" }),
    row("B1", { sub: "Audio" }),
    row("B2", { sub: "Audio", ...inEnv }),
  ];
  assert.deepEqual(
    orderRows(rows).map((k) => k.key),
    ["A2", "A3", "A5", "A1", "A4", "B2", "B1"],
  );
  assert.equal(isDefined(rows[2]), true, "a disabled line counts as defined");
  const view = {
    files: [{ id: "project", declared: true, present: true, ok: true, code: null }],
    keys: rows,
    groups: [{ id: "ai", label: "AI models" }],
  };
  const html = renderKeysPage(view, { canEdit: true, open: { ai: true } });
  const order = [...html.matchAll(/kp-sub">([^<]+)<|data-env-key="([A-Z0-9_]+)"/g)].map(
    (m) => m[1] ?? m[2],
  );
  assert.deepEqual(order, ["Art", "A2", "A3", "A5", "A1", "A4", "Audio", "B2", "B1"]);
});
