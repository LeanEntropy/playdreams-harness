import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./contract-guard.mjs";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";

const payload = (tool_name, file_path) => ({ tool_name, tool_input: { file_path, content: "{}" } });

test("Write and Edit of a *.contract.json are denied with the CLI to use", () => {
  for (const tool of ["Write", "Edit"]) {
    const d = decide(payload(tool, "C:\\proj\\docs\\features\\F-X.contract.json"));
    assert.equal(d.block, true);
    assert.match(d.reason, /use feature-contract\.mjs/);
  }
});

test("other files and other tools pass", () => {
  assert.equal(decide(payload("Write", "docs/features/F-X.md")).block, false);
  assert.equal(decide(payload("Write", "docs/features/_unowned.json")).block, false);
  assert.equal(decide(payload("Read", "docs/features/F-X.contract.json")).block, false);
});

test("pretool-dispatch routes Write through contract-guard", () => {
  const p = payload("Write", "docs/features/F-X.contract.json");
  assert.ok(checksFor(p).some((c) => c.name === "contract-guard"));
  const only = checksFor(p).filter((c) => c.name === "contract-guard");
  const r = dispatch(p, only);
  assert.equal(r.block, true);
  assert.equal(r.gate, "contract-guard");
});

test("golden guard: a Write/Edit into an approved reference is denied, a candidate is allowed", () => {
  for (const tool of ["Write", "Edit"]) {
    const d = decide(
      payload(tool, String.raw`C:\proj\docs\features\F-X\reference\approved\b\f0.png`),
    );
    assert.equal(d.block, true);
    assert.match(d.reason, /approved feature reference \(golden\)/);
    assert.match(d.reason, /feature-reference\.mjs propose/);
  }
  assert.equal(decide(payload("Write", "docs/features/F-X/reference/manifest.json")).block, true);
  assert.equal(
    decide(payload("Write", "/p/docs/features/F-X/reference/candidate-3/bloom/events.json")).block,
    false,
  );
  assert.equal(decide(payload("Write", "docs/features/F-X/scenarios/bloom.json")).block, false);
  assert.equal(decide(payload("Write", "docs/features/F-X/referencex/a.png")).block, false);
});

test("pretool-dispatch routes a golden write through contract-guard and denies it", () => {
  const p = payload("Write", "docs/features/F-X/reference/approved/s/f000.png");
  const only = checksFor(p).filter((c) => c.name === "contract-guard");
  const r = dispatch(p, only);
  assert.equal(r.block, true);
  assert.equal(r.gate, "contract-guard");
});
