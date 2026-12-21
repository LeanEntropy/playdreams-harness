// CLASSIFICATION: which verdict a row earns once the coverage gate has passed — active,
// unconsulted, stale, pinned, must-retain — and how generated projections fold onto their
// canonical source. The gate itself is in knowledge-staleness-coverage.test.mjs; the report and the
// git walk are in knowledge-staleness-report.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pinnedReason, referenceGraph } from "./knowledge-classes.mjs";
import {
  ago,
  decided,
  inv,
  NOW,
  refTree,
  wideEvents,
} from "./knowledge-staleness.fixtures.test.mjs";
import { classifyRow, STALE_AFTER_DAYS, stalenessRows } from "./knowledge-staleness.mjs";

test("STALE vs UNCONSULTED at the last-read boundary", () => {
  const base = {
    path: ".playdreams/agent-extensions/_quiet.md",
    readCount: 1,
    lastChangedAt: ago(400),
  };
  const just = classifyRow({ ...base, lastReadAt: ago(STALE_AFTER_DAYS - 1) }, decided);
  assert.equal(just.verdict, "active");
  const past = classifyRow({ ...base, lastReadAt: ago(STALE_AFTER_DAYS + 1) }, decided);
  assert.equal(past.verdict, "stale");
});

test("zero reads inside the window is UNCONSULTED, not stale", () => {
  const row = {
    path: ".playdreams/agent-extensions/_quiet.md",
    readCount: 0,
    lastChangedAt: ago(400),
  };
  const young = classifyRow(row, { ...decided, windowDays: STALE_AFTER_DAYS - 1 });
  assert.equal(young.verdict, "unconsulted");
  const old = classifyRow(row, { ...decided, windowDays: STALE_AFTER_DAYS + 1 });
  assert.equal(old.verdict, "stale");
});

test("a RECENTLY CHANGED doc is never stale — it is maintained, not abandoned", () => {
  const row = {
    path: ".playdreams/agent-extensions/_quiet.md",
    readCount: 0,
    lastChangedAt: ago(STALE_AFTER_DAYS - 1),
  };
  const v = classifyRow(row, { ...decided, windowDays: 400 });
  assert.equal(v.verdict, "unconsulted");
  assert.match(v.reason, /maintained/);
  const changeAged = classifyRow(
    { ...row, lastChangedAt: ago(STALE_AFTER_DAYS + 1) },
    {
      ...decided,
      windowDays: 400,
    },
  );
  assert.equal(changeAged.verdict, "stale");
});

test("PINNED by list: episodic material and the entry points never age", () => {
  assert.match(
    pinnedReason(".playdreams/agent-extensions/_android-release-verification.md"),
    /episodic/,
  );
  assert.match(pinnedReason(".playdreams/agent-extensions/security-guardrails.md"), /episodic/);
  assert.match(pinnedReason(".playdreams/harness-doctrine.md"), /entry point/);
  assert.match(pinnedReason("CLAUDE.md"), /entry point/);
  assert.match(
    pinnedReason(".playdreams/engines/godot/agent-extensions/coding-standards.md"),
    /entry point/,
  );
  // A token only pins inside agent-extensions — a game doc merely mentioning "release" does not.
  assert.equal(pinnedReason("docs/release-notes.md"), null);
  assert.equal(pinnedReason(".playdreams/agent-extensions/_easing-functions.md"), null);
  const v = classifyRow(
    { path: ".playdreams/agent-extensions/_telemetry.md", readCount: 0, lastChangedAt: ago(999) },
    decided,
  );
  assert.equal(v.verdict, "pinned");
});

test("MUST-RETAIN: every reference-source class protects, and the reason names it", () => {
  const root = refTree();
  const inventory = [
    "_by-hook",
    "_by-cli",
    "_by-command",
    "_by-persona",
    "_by-skill",
    "_by-doctrine",
    "_by-nobody",
  ].map((n) => inv(`.playdreams/agent-extensions/${n}.md`));
  const refs = referenceGraph(inventory, root);
  const expect = {
    "_by-hook": "hook",
    "_by-cli": "cli",
    "_by-command": "command",
    "_by-persona": "persona",
    "_by-skill": "skill",
    "_by-doctrine": "doctrine",
  };
  for (const [name, cls] of Object.entries(expect)) {
    const hit = refs.get(`.playdreams/agent-extensions/${name}.md`);
    assert.ok(hit, `${name} should be referenced`);
    assert.equal(hit.sourceClass, cls);
    const v = classifyRow(
      {
        path: `.playdreams/agent-extensions/${name}.md`,
        readCount: 0,
        lastChangedAt: ago(999),
        reference: hit,
      },
      decided,
    );
    assert.equal(v.verdict, "must-retain");
    assert.match(v.reason, new RegExp(`referenced by ${cls} `));
  }
  assert.equal(refs.has(".playdreams/agent-extensions/_by-nobody.md"), false);
});

test("MUST-RETAIN: a file never references itself into protection", () => {
  const root = refTree();
  const refs = referenceGraph([inv(".playdreams/harness-doctrine.md", "doctrine")], root);
  assert.equal(refs.has(".playdreams/harness-doctrine.md"), false);
});

test("generated .claude projections: reads fold onto the canonical, and none is ever listed", () => {
  const inventory = [
    inv(".playdreams/skills/thing/SKILL.md", "skill"),
    inv(".claude/skills/thing/SKILL.md", "skill"),
    inv(".playdreams/agent-extensions/_quiet.md"),
  ];
  const events = [
    ...wideEvents(),
    {
      kind: "knowledge",
      event: "read",
      ok: true,
      path: ".claude/skills/thing/SKILL.md",
      session: "sX",
      ts: ago(1),
    },
  ];
  const rows = stalenessRows({ inventory, events, now: NOW });
  assert.ok(
    rows.every((r) => !r.path.startsWith(".claude/")),
    "no generated path may ever be flagged",
  );
  const canonical = rows.find((r) => r.path === ".playdreams/skills/thing/SKILL.md");
  assert.equal(canonical.readCount, 1, "the projection's read counts for its canonical source");
  assert.equal(canonical.verdict, "active");
});
