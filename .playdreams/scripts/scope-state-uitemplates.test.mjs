import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initState,
  stampUiTemplatesApplied,
  stampUiTemplatesProposed,
  summarizeState,
  uiTemplatesProposed,
} from "./scope-state.mjs";

const now = () => "2026-06-25T00:00:00.000Z";

test("initState seeds uiTemplates as not-proposed", () => {
  const s = initState({ name: "G" }, now);
  assert.deepEqual(s.uiTemplates, {
    proposed: false,
    proposedAt: null,
    consolidatedScreens: [],
    appliedAt: null,
  });
  assert.equal(uiTemplatesProposed(s), false);
});

test("stampUiTemplatesProposed flips proposed once and records the registry page", () => {
  let s = initState({ name: "G" }, now);
  s = stampUiTemplatesProposed(s, { registryPage: "art-ui-templates" }, now);
  assert.equal(s.uiTemplates.proposed, true);
  assert.equal(s.uiTemplates.proposedAt, "2026-06-25T00:00:00.000Z");
  assert.equal(s.uiTemplates.registryPage, "art-ui-templates");
  assert.equal(uiTemplatesProposed(s), true);
});

test("stampUiTemplatesApplied records the consolidated screens + appliedAt", () => {
  let s = stampUiTemplatesProposed(
    initState({ name: "G" }, now),
    { registryPage: "art-ui-templates" },
    now,
  );
  s = stampUiTemplatesApplied(s, { screens: ["pause_screen", "game_over"] }, now);
  assert.deepEqual(s.uiTemplates.consolidatedScreens, ["pause_screen", "game_over"]);
  assert.equal(s.uiTemplates.appliedAt, "2026-06-25T00:00:00.000Z");
  assert.equal(s.uiTemplates.proposed, true, "stays proposed");
});

test("uiTemplatesProposed reads false on a pre-existing state without the block (back-compat)", () => {
  assert.equal(uiTemplatesProposed({ schemaVersion: 1 }), false);
  assert.equal(uiTemplatesProposed(null), false);
});

test("summarizeState surfaces the ui-tmpl flag once proposed", () => {
  const s = stampUiTemplatesProposed(
    initState({ name: "G" }, now),
    { registryPage: "art-ui-templates" },
    now,
  );
  assert.match(summarizeState(s), /ui-tmpl=proposed/);
  assert.ok(
    !/ui-tmpl/.test(summarizeState(initState({ name: "G" }, now))),
    "absent before proposed",
  );
});
