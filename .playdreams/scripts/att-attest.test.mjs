import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { NON_PERSON_WITNESSES, recordAttestation, validateAttestation } from "./att-attest.mjs";
import { ATT_RECORD, readAttAttestation } from "./lib/att-evidence.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const ARGS = {
  version: "1.2.0",
  device: "iPhone 15 / iOS 26.1",
  locale: "en-US",
  observed: "prompt-shown",
  witness: "Dana Levi",
  sawIt: true,
};
const CTX = { trackingDeclared: true, existing: [] };
const refuse = (args, ctx = CTX) => {
  const r = validateAttestation({ ...ARGS, ...args }, ctx);
  assert.equal(r.ok, false, "expected a refusal");
  return r.reason;
};

test("a complete eyewitness record is accepted", () => {
  assert.deepEqual(validateAttestation(ARGS, CTX), { ok: true, reason: "" });
});

test("refuses an --observed outside the two outcomes", () => {
  assert.match(refuse({ observed: "maybe" }), /--observed/);
});

test("refuses a witness that is not a person", () => {
  assert.ok(NON_PERSON_WITNESSES.size >= 13);
  for (const w of ["CI", "ci.", "Claude", "n/a", "Automation", "TBD", "bot"])
    assert.match(refuse({ witness: w }), /witness/, w);
});

test("refuses prompt-shown from an EEA locale", () => {
  assert.match(refuse({ locale: "en-GB" }), /EEA/);
  assert.match(refuse({ locale: "de_DE" }), /EEA/);
  assert.equal(
    validateAttestation({ ...ARGS, observed: "prompt-absent", locale: "de-DE" }, CTX).ok,
    true,
  );
});

test("refuses a second live entry for the version without --supersede", () => {
  const existing = [{ ...ARGS, observed: "prompt-absent", recordedAt: "x" }];
  assert.match(refuse({}, { trackingDeclared: true, existing }), /--supersede/);
  assert.equal(
    validateAttestation({ ...ARGS, supersede: true }, { trackingDeclared: true, existing }).ok,
    true,
  );
});

test("refuses without --i-saw-it", () => {
  assert.match(refuse({ sawIt: false }), /--i-saw-it/);
});

test("refuses when the game does not declare tracking", () => {
  assert.match(
    refuse({}, { trackingDeclared: false, existing: [] }),
    /att-attest only records games that declare tracking/,
  );
});

const PRESET = (tracking) =>
  `[preset.0]\n\nname="iOS"\nplatform="iOS"\n\n[preset.0.options]\n\nprivacy/tracking_enabled=${tracking}\n`;

function project({ tracking = true, projectGodot = "" } = {}) {
  const root = makeTempDir("pd-att-attest-");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write("export_presets.cfg", PRESET(tracking));
  write("project.godot", projectGodot);
  return root;
}
const records = (root) => JSON.parse(readFileSync(join(root, ATT_RECORD), "utf8"));

test("supersede keeps the old entry marked superseded", () => {
  const root = project();
  assert.equal(recordAttestation({ root, args: { ...ARGS, observed: "prompt-absent" } }).ok, true);
  assert.equal(recordAttestation({ root, args: ARGS }).ok, false);
  assert.equal(recordAttestation({ root, args: { ...ARGS, supersede: true } }).ok, true);
  const all = records(root);
  assert.equal(all.length, 2);
  assert.equal(all[0].superseded, true);
  assert.equal(all[0].observed, "prompt-absent");
  assert.equal(all[1].superseded, undefined);
  assert.equal(readAttAttestation(root, "1.2.0", { admobAppId: "" }).attested, true);
});

test("record stores admobIosAppId from project.godot", () => {
  const id = "ca-app-pub-1234567890123456~42";
  const root = project({ projectGodot: `[admob]\n\ngeneral/ios/app_id="${id}"\n` });
  const r = recordAttestation({ root, args: ARGS, now: () => "2026-11-11T00:00:00.000Z" });
  assert.equal(r.ok, true, r.reason);
  const [entry] = records(root);
  assert.equal(entry.admobIosAppId, id);
  assert.equal(entry.recordedAt, "2026-11-11T00:00:00.000Z");
  assert.equal(entry.witness, "Dana Levi");
});

test("refuses a project that does not declare tracking", () => {
  const root = project({ tracking: false });
  const r = recordAttestation({ root, args: ARGS });
  assert.equal(r.ok, false);
  assert.match(r.reason, /att-attest only records games that declare tracking/);
});

test("prompt-absent never satisfies the gate", () => {
  const root = project();
  recordAttestation({ root, args: { ...ARGS, observed: "prompt-absent" } });
  const a = readAttAttestation(root, "1.2.0", { admobAppId: "" });
  assert.equal(a.attested, false);
  assert.match(a.reason, /prompt-absent/);
});
