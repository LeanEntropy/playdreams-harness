// Keys page Rename and Move controls (Keys plan 3.2-3.4, stage 9): where they appear, that every
// control carries its parity mark, that the bodies sent hold names and file ids only, and that the
// row renders the confirm and the name editor without any value.
import assert from "node:assert/strict";
import { test } from "node:test";
import { moveButton, moveRenameClick, renameButton } from "./keys-move.js";
import { renderRow } from "./keys-row-view.js";

const key = (o = {}) => ({
  key: o.key ?? "OPENAI_API_KEY",
  class: "publisher",
  secret: true,
  canonical: o.key ?? "OPENAI_API_KEY",
  active: "project",
  assignments: { project: true, publisher: false },
  lines: { project: 1, publisher: 0 },
  description: "",
  ...o,
});
const buttons = (html) => html.match(/<button\b[^>]*>/g) ?? [];

test("Move shows on a chip only when the other file may hold the key and does not yet", () => {
  const ctx = { canEdit: true, pubReady: true, display: {} };
  assert.match(renderRow(key(), ctx), /Move to the publisher file/);
  assert.doesNotMatch(renderRow(key(), { ...ctx, pubReady: false }), /Move to/);
  const both = key({ assignments: { project: true, publisher: true } });
  assert.doesNotMatch(renderRow(both, ctx), /Move to/);
  assert.doesNotMatch(renderRow(key({ class: "project" }), ctx), /Move to/, ".env-only class");
  assert.equal(moveButton(key(), "project", { movable: false }), "");
});

test("Rename: one click to the canonical name for an alias, an editor for a custom key", () => {
  const alias = key({ key: "RUNCOMFY_API_KEY", canonical: "RUNCOMFY_TOKEN", class: "publisher" });
  assert.match(renameButton(alias, "project"), /data-keys-rename-to="RUNCOMFY_TOKEN"/);
  assert.match(
    renameButton(key({ key: "MY_PARAM", class: "unclassified" }), "project"),
    /data-keys-rename="1"/,
  );
  assert.equal(renameButton(key(), "project"), "", "a registered key never renames");
});

test("every control carries data-action=env_settings or data-local; no value in markup", () => {
  const ctx = { canEdit: true, pubReady: true, display: {} };
  const custom = key({ key: "MY_PARAM", class: "unclassified", secret: true });
  const states = [
    renderRow(custom, ctx),
    renderRow(custom, { ...ctx, moving: { key: "MY_PARAM", file: "project" } }),
    renderRow(custom, { ...ctx, renaming: { key: "MY_PARAM", file: "project" } }),
  ];
  for (const html of states)
    for (const b of buttons(html))
      assert.match(b, /data-action="env_settings"|data-local="/, `unmarked control: ${b}`);
  assert.match(states[1], /Move MY_PARAM from \.env to the publisher file\?/);
  assert.match(states[2], /class="kp-rename-input"[^>]*data-local="rename-input"/);
  assert.doesNotMatch(states.join(""), /\svalue="/);
});

test("the clicks send names and file ids only, and refuse a bad new name", () => {
  const sent = [];
  const notes = [];
  const s = { view: { version: { project: "v1", publisher: "v2" } } };
  const ctx = {
    s,
    show: () => {},
    msg: (m) => notes.push(m),
    send: (b) => sent.push(b),
    nameProblem: (n) => (/^[A-Z_][A-Z0-9_]*$/.test(n) ? "" : "bad name"),
  };
  const at = { key: "MY_PARAM", file: "project" };
  const click = (dataset, input) =>
    moveRenameClick({ dataset, closest: () => ({ querySelector: () => input }) }, at, ctx);
  assert.equal(click({ keysMove: "1" }), true);
  assert.deepEqual(s.moving, at);
  click({ keysMoveYes: "1" });
  click({ keysRenameTo: "MY_TOKEN" });
  click({ keysRenameSave: "1" }, { value: " NEW_NAME " });
  click({ keysRenameSave: "1" }, { value: "bad name" });
  assert.deepEqual(sent, [
    { move: { key: "MY_PARAM", from: "project", to: "publisher" }, versions: s.view.version },
    { rename: { file: "project", from: "MY_PARAM", to: "MY_TOKEN" }, version: "v1" },
    { rename: { file: "project", from: "MY_PARAM", to: "NEW_NAME" }, version: "v1" },
  ]);
  assert.deepEqual(notes, ["bad name"]);
  assert.equal(click({ keysEdit: "1" }), false, "other controls pass through");
});
