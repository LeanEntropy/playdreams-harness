// Release facts from a manifest's changelog[]: version, date, security mark.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSecurityEntry, parseReleases } from "./release-notes.mjs";

const MANIFEST = JSON.stringify({
  templateVersion: "1.187.1",
  changelog: [
    "## v1.187.1 (2026-11-14)\n### Fixes\n- fix(x): y",
    "## v1.187.0 (2026-11-14)\n### Fixes\n- fix(tool-currency): install gopeak past GHSA-v24g-v3px-jxv7",
  ],
});

test("parseReleases: version, date and security mark per changelog entry", () => {
  assert.deepEqual(parseReleases(MANIFEST), [
    { version: "1.187.1", date: "2026-11-14", security: false },
    { version: "1.187.0", date: "2026-11-14", security: true },
  ]);
});

test("parseReleases: caps at max, skips unparseable headings, missing date -> null", () => {
  const text = JSON.stringify({
    changelog: ["## v1.2.0\n- a", "no heading", "## v1.1.0 (2026-01-02)\n- b", 7],
  });
  assert.deepEqual(parseReleases(text), [
    { version: "1.2.0", date: null, security: false },
    { version: "1.1.0", date: "2026-01-02", security: false },
  ]);
  assert.equal(parseReleases(text, 1).length, 1);
});

test("parseReleases: non-JSON or no changelog -> []", () => {
  assert.deepEqual(parseReleases("not json"), []);
  assert.deepEqual(parseReleases(JSON.stringify({ templateVersion: "1.0.0" })), []);
  assert.deepEqual(parseReleases(undefined), []);
});

test("isSecurityEntry: Security heading, security scope, GHSA or CVE id", () => {
  assert.equal(isSecurityEntry("## v1.0.0\n### Security\n- fix(a): b"), true);
  assert.equal(isSecurityEntry("- fix(security): x"), true);
  assert.equal(isSecurityEntry("CVE-2026-1"), true);
  assert.equal(isSecurityEntry("GHSA-v24g-v3px-jxv7"), true);
  assert.equal(isSecurityEntry("security-guardrails doc tweak"), false);
  assert.equal(isSecurityEntry(undefined), false);
});
