// @policy-test
// A SHIPPED MODULE SHIPS ITS TEST. An update proves itself on the installed tree only if the tests
// are there (install-customization-*.test.mjs already assume it), and "which tests ship" was a
// per-file guess — 253 shipped, 164 did not, the precompact hooks among the missing. The rule is
// now decidable: for every `X.mjs` in managed.files, `X.test.mjs` on disk ⇒ `X.test.mjs` listed.
// Two held-out classes, both the SAME content tests ship-boundary.test.mjs enforces (so nothing
// here can require what that guard forbids): a test that reads a fixture tree that does not ship,
// and a test whose content names the dev-only harness dir. Tokens are built from parts so this
// file never reports itself.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const MANIFEST = join(REPO_ROOT, ".playdreams", "template-manifest.json");
const FIXTURE_DIR = `__${"fixtures"}__`;
const DEV_DIR = `${"harness"}-dev/`;

/** Why a test on disk may stay out of managed.files — null when it must ship. */
export function heldOutReason(src) {
  if (src.includes(FIXTURE_DIR)) return "reads a fixture tree that does not ship";
  if (src.includes(DEV_DIR)) return "names the dev-only harness dir a shipped file may not carry";
  return null;
}

/** `{ missing, heldOut }` over a manifest's managed.files and a `readTest(rel) -> src|null`. */
export function testShippingVerdict(files, readTest) {
  const listed = new Set(files);
  const missing = [];
  const heldOut = [];
  for (const f of files) {
    if (!f.endsWith(".mjs") || f.endsWith(".test.mjs")) continue;
    const t = f.replace(/\.mjs$/, ".test.mjs");
    if (listed.has(t)) continue;
    const src = readTest(t);
    if (src === null) continue; // no test on disk — nothing to ship
    const why = heldOutReason(src);
    if (why) heldOut.push({ test: t, why });
    else missing.push(t);
  }
  return { missing, heldOut };
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const files = (manifest.managed.files || []).map((p) => p.replaceAll("\\", "/"));
const readTest = (rel) => {
  const abs = join(REPO_ROOT, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
};

test("MANIFEST POLICY: every shipped module's on-disk test is shipped, unless held out for cause", () => {
  const { missing } = testShippingVerdict(files, readTest);
  assert.deepEqual(
    missing,
    [],
    "these tests exist beside a shipped module but are not in managed.files — add them right after " +
      "their module (or, if the test cannot run on an installed tree, make it read its fixture so the " +
      "held-out rule applies):\n  " +
      missing.join("\n  "),
  );
});

test("MANIFEST POLICY: the policy is stated in the manifest, next to the list it governs", () => {
  assert.match(
    String(manifest.policy ?? ""),
    /test/i,
    'template-manifest.json needs a top-level "policy" string naming the shipped-test rule',
  );
});

test("testShippingVerdict: missing vs held-out, and a module with no test is not a finding", () => {
  const src = {
    "a.test.mjs": "plain",
    "b.test.mjs": `reads ${FIXTURE_DIR}/x`,
    "c.test.mjs": `${DEV_DIR}x`,
  };
  const v = testShippingVerdict(
    ["a.mjs", "b.mjs", "c.mjs", "d.mjs", "e.mjs", "e.test.mjs"],
    (t) => src[t] ?? null,
  );
  assert.deepEqual(v.missing, ["a.test.mjs"]);
  assert.deepEqual(
    v.heldOut.map((h) => h.test),
    ["b.test.mjs", "c.test.mjs"],
  );
});
