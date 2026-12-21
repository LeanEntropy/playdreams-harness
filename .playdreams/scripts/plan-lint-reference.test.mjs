import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceRules } from "./plan-lint-reference.mjs";

test("a failing design verdict yields one blocking untagged-design-claim on a reference project", () => {
  const v = referenceRules("x", {
    referenceProject: true,
    designVerdict: { status: "fail", detail: "docs/game-brief.md:3 — carries no provenance tag" },
  });
  assert.equal(v.length, 1);
  assert.equal(v[0].rule, "untagged-design-claim");
  assert.equal(v[0].blocking, true);
  assert.match(v[0].message, /carries no provenance tag/);
});

test("an unverifiable design verdict ALSO blocks — a plan on a design it cannot judge invents", () => {
  const v = referenceRules("x", {
    referenceProject: true,
    designVerdict: { status: "unverifiable", reason: "no design document" },
  });
  assert.equal(v.length, 1);
  assert.equal(v[0].blocking, true);
  assert.match(v[0].message, /no design document/);
});

test("a passing design verdict yields no violation", () => {
  assert.deepEqual(
    referenceRules("x", {
      referenceProject: true,
      designVerdict: { status: "pass", checked: 1, of: 1 },
    }),
    [],
  );
});

test("not a reference project => no reference rules fire, whatever the design verdict", () => {
  assert.deepEqual(
    referenceRules("x", {
      referenceProject: false,
      designVerdict: { status: "fail", detail: "x" },
    }),
    [],
  );
  assert.deepEqual(referenceRules("x", {}), []);
});

// ── Task 1.6: video-read-citation, per declared read, scoped severity ──────────────────────────────
const stubRead = (id, status, extra = {}) => ({
  root: `/reads/${id}`,
  check: () => ({ v: { status, reason: `stub ${status}`, ...extra } }),
});

test("video-read-citation: fail and absent block on ANY lane; a passing read yields nothing", () => {
  for (const referenceProject of [true, false]) {
    const v = referenceRules("plan", {
      referenceProject,
      videoReads: [
        stubRead("clip-a", "fail"),
        stubRead("clip-b", "absent"),
        stubRead("clip-c", "pass"),
      ],
    });
    const byId = v.filter((x) => x.rule === "video-read-citation");
    assert.equal(byId.length, 2, `lane ref=${referenceProject}: only fail+absent surface`);
    assert.ok(
      byId.every((x) => x.blocking === true),
      "fail/absent block regardless of lane",
    );
    assert.ok(
      byId.some((x) => x.path === "read clip-a") && byId.some((x) => x.path === "read clip-b"),
    );
  }
});

test("video-read-citation: unverifiable BLOCKS on the reference lane and is ADVISORY off it", () => {
  const onRef = referenceRules("plan", {
    referenceProject: true,
    videoReads: [stubRead("clip-a", "unverifiable")],
  }).find((x) => x.rule === "video-read-citation");
  assert.equal(onRef.blocking, true, "on the reference lane an unverifiable citation blocks");

  const offRef = referenceRules("plan", {
    referenceProject: false,
    videoReads: [stubRead("clip-a", "unverifiable")],
  }).find((x) => x.rule === "video-read-citation");
  assert.equal(
    offRef.blocking,
    false,
    "off the reference lane it is advisory (surfaced, non-blocking)",
  );
});
