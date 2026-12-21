import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkRights, loadRights, RIGHTS_VALUES } from "./art-extract-rights.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function dir() {
  const d = join(makeTempDir("art-rights-"), "frames");
  mkdirSync(d);
  return d;
}

test("refuses by default and on every non-declaration", () => {
  for (const bad of [
    undefined,
    null,
    {},
    { rights: "" },
    { rights: "maybe" },
    { rights: "fair-use" },
  ]) {
    const v = checkRights(bad);
    assert.equal(v.ok, false);
    assert.match(v.reason, /REFUSED/);
  }
});

test("refuses an accepted value with no declarer", () => {
  const v = checkRights({ rights: "owner" });
  assert.equal(v.ok, false);
  assert.match(v.reason, /declaredBy/);
});

test("accepts each declared value with a declarer", () => {
  for (const r of RIGHTS_VALUES) {
    const v = checkRights({ rights: r, declaredBy: "director", source: "own game capture" });
    assert.equal(v.ok, true);
    assert.equal(v.rights, r);
    assert.equal(v.declaredBy, "director");
  }
});

test("the refusal message names the flag and the file, so the fix is obvious", () => {
  const { reason } = checkRights(null);
  assert.match(reason, /--rights <owner\|licensed\|public-domain>/);
  assert.match(reason, /reference-rights\.json/);
  assert.match(reason, /No default that permits extraction/i);
});

test("loadRights prefers the flag, then a file, then nothing", () => {
  const d = dir();
  assert.equal(loadRights({}, d), null);
  writeFileSync(
    join(d, "reference-rights.json"),
    JSON.stringify({ rights: "owner", declaredBy: "d" }),
  );
  assert.equal(loadRights({}, d).rights, "owner");
  assert.equal(loadRights({}, d).rightsFile, join(d, "reference-rights.json"));
  assert.equal(loadRights({ rights: "licensed", rightsNote: "n" }, d).rights, "licensed");
});

test("an explicit --rights-file is honoured over the default location", () => {
  const d = dir();
  const alt = join(d, "elsewhere.json");
  writeFileSync(alt, JSON.stringify({ rights: "public-domain", declaredBy: "d" }));
  assert.equal(loadRights({ rightsFile: alt }, d).rights, "public-domain");
});
