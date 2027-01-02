// A CORRUPT CONSTRAINTS STORE IS NOT AN EMPTY ONE. A read or parse failure used to read as `[]`: the
// dispatch ran silently without constraints, and the next add rewrote the store with only the new
// rule — every other owner constraint gone. A missing file is empty; an unreadable one warns on every
// dispatch (which still runs) and refuses every mutation until it is repaired, the bytes untouched.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { decide } from "../../hooks/memory-replay-gate.mjs";
import {
  addConstraint,
  constraintsFile,
  constraintsSection,
  removeConstraint,
} from "./owner-constraints.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = () => "2026-11-04T10:00:00.000Z";
const BROKEN = '{ "constraints": [ { "id": "OC-dani-1", "rule": "Keep the store line';

function corrupt() {
  const root = makeTempDir("pd-oc-corrupt-");
  mkdirSync(dirname(constraintsFile(root, "dani")), { recursive: true });
  writeFileSync(constraintsFile(root, "dani"), BROKEN);
  return root;
}

test("an add to an unreadable store is refused and the store's bytes are untouched", () => {
  const root = corrupt();
  assert.throws(
    () => addConstraint(root, { role: "dani", rule: "A new rule.", now: NOW }),
    /unreadable.*repair/s,
  );
  assert.throws(
    () => removeConstraint(root, { role: "dani", id: "OC-dani-1", now: NOW }),
    /unreadable/,
  );
  assert.equal(readFileSync(constraintsFile(root, "dani"), "utf8"), BROKEN);
});

test("a dispatch still runs over an unreadable store, but warns loudly", () => {
  const root = corrupt();
  assert.equal(constraintsSection(root, "dani").corrupt, true);
  const d = decide(
    { tool_name: "Agent", tool_input: { subagent_type: "dani", prompt: "go" } },
    { root, now: NOW() },
  );
  assert.equal(d.block, false);
  assert.match(d.reason, /OWNER CONSTRAINTS unreadable/);
});

test("a missing store is simply empty: adds work, no warning", () => {
  const root = makeTempDir("pd-oc-missing-");
  assert.equal(constraintsSection(root, "dani").corrupt, false);
  assert.equal(addConstraint(root, { role: "dani", rule: "A rule.", now: NOW }).id, "OC-dani-1");
});
