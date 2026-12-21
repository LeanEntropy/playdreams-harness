// C4 — harvest lists what a project already staged for the harness (log entries, sections under a
// "STAGED FOR THE HARNESS" / "Harness Feedback" heading), each with a ref that cites cleanly, and
// writes nothing.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { harvestFile, runCli } from "./knowledge-harvest.mjs";
import { resolveKnowledgeEvidence } from "./lesson-evidence.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const tree = (root) => {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(`${relative(root, p)}:${statSync(p).mtimeMs}`);
    }
  };
  walk(root);
  return out.sort();
};

function project() {
  const root = makeTempDir("pd-kb-harvest-");
  put(
    root,
    "docs/postmortem.md",
    "# Postmortem\n\n## What went well\n\nx\n\n## STAGED FOR THE HARNESS\n\n### Particle damping\n\nA\n\n### Level pacing\n\nB\n\n## Other\n\nC\n",
  );
  put(root, "docs/plain.md", "# Plain\n\n## Particle damping\n\nnot staged\n");
  put(root, "docs/feedback.md", "# Harness Feedback\n\nOne flat section, no sub-headings.\n");
  put(
    root,
    ".playdreams/var/civi/design-log.md",
    "# Design Log\n\n## 1. Lesson — 2026-08-01\n\n> a\n\n## 2. Lesson — 2026-08-15\n\n> b\n",
  );
  put(root, ".playdreams/var/jen/art-log.md", "# Art Log\n\n## 2026-09-01 — Palette\n\n> warm\n");
  return root;
}

test("a staged doc yields each sub-heading under the marker, with a ref that cites", () => {
  const root = project();
  const c = harvestFile(root, "docs/postmortem.md");
  assert.deepEqual(
    c.map((x) => [x.heading, x.location, x.ref]),
    [
      ["Particle damping", "docs/postmortem.md:9", "docs/postmortem.md#Particle damping"],
      ["Level pacing", "docs/postmortem.md:13", "docs/postmortem.md#Level pacing"],
    ],
  );
  for (const x of c) assert.equal(resolveKnowledgeEvidence(root, x.ref).type, "project-doc");
  // A marker heading with no sub-headings is itself the passage.
  assert.deepEqual(
    harvestFile(root, "docs/feedback.md").map((x) => x.heading),
    ["Harness Feedback"],
  );
});

test("a file without the marker yields none", () => {
  const root = project();
  assert.deepEqual(harvestFile(root, "docs/plain.md"), []);
  const r = runCli(["--from", "docs/plain.md", "--root", root]);
  assert.equal(r.verdict.status, "unverifiable");
  assert.equal(r.candidates.length, 0);
});

test("logs yield every entry; a design-log entry cites as DL-<n>", () => {
  const root = project();
  const dl = harvestFile(root, ".playdreams/var/civi/design-log.md");
  assert.deepEqual(
    dl.map((x) => x.ref),
    ["DL-1", "DL-2"],
  );
  assert.equal(resolveKnowledgeEvidence(root, "DL-2").type, "project-log");
  const art = harvestFile(root, ".playdreams/var/jen/art-log.md");
  assert.equal(art.length, 1);
  assert.equal(resolveKnowledgeEvidence(root, art[0].ref).type, "project-log");
});

test("the default sweep reads the logs + docs/**, and writes nothing", () => {
  const root = project();
  const before = tree(root);
  const r = runCli(["--root", root]);
  assert.equal(r.verdict.status, "pass");
  assert.deepEqual(r.candidates.map((x) => x.heading).sort(), [
    "1. Lesson — 2026-08-01",
    "2. Lesson — 2026-08-15",
    "2026-09-01 — Palette",
    "Harness Feedback",
    "Level pacing",
    "Particle damping",
  ]);
  assert.match(r.lines.at(-1), /Nothing was written/);
  assert.deepEqual(tree(root), before, "no file written or touched");
  assert.throws(() => runCli(["--from", "docs/missing.md", "--root", root]), /does not exist/);
});
