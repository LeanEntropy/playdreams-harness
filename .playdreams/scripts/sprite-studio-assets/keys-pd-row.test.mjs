// The PlayDreams card (Keys plan 4.3; compact rework 2026-12-08): the sign-in sits under the
// PLAYDREAMS_MCP_TOKEN row inside the framed card at the top (its ⋮ menu keeps Edit / Delete), "Use a key I already have" opens that row's .env
// editor, and the sign-in probes again after a save on the row (mountPdSignin's reprobe).
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderKeysPage } from "./keys-view.js";
import { mountPdSignin, PD_SIGNIN_ROUTE, renderPdSignin } from "./settings-pd-signin.js";

const token = {
  key: "PLAYDREAMS_MCP_TOKEN",
  class: "machine",
  secret: true,
  kind: "token",
  clientExposed: false,
  description: "Your PlayDreams key.",
  group: "playdreams",
  sub: "",
  active: "project",
  canonical: "PLAYDREAMS_MCP_TOKEN",
  lines: { project: 1, publisher: 0 },
  assignments: { project: true, publisher: false },
};
const view = {
  files: [
    { id: "project", declared: true, present: true, ok: true, code: null },
    { id: "publisher", declared: false, present: false, ok: false, code: null },
  ],
  keys: [token],
  groups: [{ id: "playdreams", label: "PlayDreams" }],
  version: { project: "v1", publisher: null },
};

test("the sign-in sits in the PlayDreams card, under the key row", () => {
  const html = renderKeysPage(view, {
    canEdit: true,
    open: { playdreams: true },
    slots: { PLAYDREAMS_MCP_TOKEN: '<div data-pd-slot=""></div>' },
  });
  const row = /<section class="kp-card"[\s\S]*?<\/section>/.exec(html)[0];
  assert.ok(html.indexOf("kp-card") < html.indexOf("kp-files"), "the card is the first panel");
  assert.match(row, /data-env-key="PLAYDREAMS_MCP_TOKEN"/);
  assert.match(row, /data-pd-slot=""/, "the sign-in slot is in the row");
  assert.match(row, /data-keys-edit="1" data-key="PLAYDREAMS_MCP_TOKEN" data-file="project"/);
  assert.match(row, /data-keys-delete="1" data-key="PLAYDREAMS_MCP_TOKEN" data-file="project"/);
  assert.equal((html.match(/data-pd-slot/g) ?? []).length, 1, "one sign-in, nowhere else");
});

test("signed out: 'Use a key I already have' opens the row's .env editor", () => {
  const out = renderPdSignin({ view: { state: "signed-out" } }, true);
  assert.match(
    out,
    /<button class="btn" type="button" data-local="keys-edit" data-keys-edit="1" data-key="PLAYDREAMS_MCP_TOKEN" data-file="project">Use a key I already have<\/button>/,
  );
  assert.doesNotMatch(out, /Paste it into PLAYDREAMS_MCP_TOKEN above/);
});

test("mountPdSignin returns reprobe: a save on the row probes the sign-in again", async () => {
  const sent = [];
  const call = async (route, { body }) => {
    sent.push([route, body.action]);
    return { state: "signed-out" };
  };
  const host = { innerHTML: "", addEventListener() {} };
  const pd = mountPdSignin(host, call, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, [[PD_SIGNIN_ROUTE, "probe"]]);
  await pd.reprobe();
  assert.deepEqual(sent.at(-1), [PD_SIGNIN_ROUTE, "probe"]);
  assert.equal(sent.length, 2);
  const locked = mountPdSignin(host, call, false);
  await locked.reprobe();
  assert.equal(sent.length, 2, "a locked tab never probes");
});
