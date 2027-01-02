// Keys page path autofill, page side (Keys plan 3.6 / 4.2, stage 6): an unset path key's editor
// shows the picker (several candidates) and the chosen source; a candidate path sits only in a
// data-pd-secret node, never in an attribute; a set key or a secret never gets candidates; the
// Detect button is an env_settings control; studio_state never learns a candidate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { detectButton, foundNote, renderPicker } from "./keys-detect-view.js";
import { renderRow } from "./keys-row-view.js";
import { keysPageState } from "./keys-view.js";

const CANARY = "pdcanary_detect_9f3a";
const row = (key, over = {}) => ({
  key,
  class: "project",
  secret: false,
  kind: "path",
  clientExposed: false,
  description: "",
  canonical: key,
  active: null,
  lines: { project: 0, publisher: 0 },
  assignments: { project: false, publisher: false },
  ...over,
});
const candidates = {
  GODOT_BIN: [
    {
      path: `C:/${CANARY}/a/Godot_v4.7-stable_win64.exe`,
      source: "Steam",
      version: "4.7.stable",
      ok: true,
    },
    { path: `C:/${CANARY}/b/godot.exe`, source: "found in PATH", ok: true },
  ],
  BLENDER_BIN: [{ path: `/opt/${CANARY}/blender`, source: "system install", ok: true }],
};
// Every value-bearing node with its content removed: what a capture keeps.
const outside = (html) =>
  html
    .replace(/<(\w+)\b[^>]*\bdata-pd-secret\b[^>]*>[^<]*<\/\1>/g, "")
    .replace(/<input\b[^>]*>/g, "");

test("an unset path key's editor: the picker, the chosen source, paths only in secret nodes", () => {
  const ctx = {
    canEdit: true,
    candidates,
    editing: { key: "GODOT_BIN", file: "project", pick: 0 },
  };
  const html = renderRow(row("GODOT_BIN"), ctx);
  assert.match(html, /<ul class="kp-pick">/);
  assert.match(html, /data-pick="0"[^>]*>Use<\/button>/);
  assert.match(html, /data-pick="-1"[^>]*>Other path…/);
  assert.match(html, /Detected: Steam \(4\.7\.stable\)\. Check it, then Save\./);
  assert.ok(!outside(html).includes(CANARY), "a candidate path is only in data-pd-secret nodes");
  for (const tag of html.match(/<button\b[^>]*>/g) ?? [])
    assert.match(tag, /data-(action|local)=/, tag);
  const one = renderRow(row("BLENDER_BIN"), {
    ...ctx,
    editing: { key: "BLENDER_BIN", file: "project", pick: 0 },
  });
  assert.doesNotMatch(one, /kp-pick/, "one candidate: prefilled, no picker");
  assert.match(one, /Detected: system install/);
  const typed = renderRow(row("GODOT_BIN"), {
    ...ctx,
    editing: { key: "GODOT_BIN", file: "project", pick: -1 },
  });
  assert.doesNotMatch(typed, /Detected:/, "Other path: no source line");
});

test("a set key or a secret is never offered a candidate; an unset row says what was found", () => {
  const set = renderRow(
    row("GODOT_BIN", { active: "project", lines: { project: 1, publisher: 0 } }),
    {
      canEdit: true,
      candidates,
      editing: { key: "GODOT_BIN", file: "project" },
    },
  );
  assert.doesNotMatch(set, /kp-pick|Detected/, "detection never replaces a set value");
  const secret = renderRow(row("GODOT_BIN", { secret: true }), {
    canEdit: true,
    candidates,
    editing: { key: "GODOT_BIN", file: "project" },
  });
  assert.doesNotMatch(secret, /kp-pick|Detected/);
  const idle = renderRow(row("GODOT_BIN"), { canEdit: true, candidates });
  assert.match(idle, /Detected on this machine: 2 paths/);
  assert.equal(foundNote([]), "");
  assert.doesNotMatch(renderRow(row("GODOT_BIN"), { canEdit: false, candidates }), /Detected/);
});

test("the Detect button is an env_settings control; studio_state never carries candidates", () => {
  assert.match(
    detectButton("engine"),
    /<button class="btn" type="button" data-action="env_settings" data-keys-detect="engine">Detect tool paths<\/button>/,
  );
  assert.equal(renderPicker("X", [], 0), "");
  const st = keysPageState({ canEdit: true, open: { engine: true }, candidates });
  assert.ok(!JSON.stringify(st).includes(CANARY));
  assert.deepEqual(Object.keys(st).sort(), ["editable", "open", "route"]);
});
