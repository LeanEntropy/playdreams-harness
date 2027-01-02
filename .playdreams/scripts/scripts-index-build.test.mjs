// @policy-test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildIndex,
  extractFlags,
  extractPurpose,
  groupOf,
  INDEX_REL,
  renderIndex,
  shimDriver,
} from "./scripts-index-build.mjs";

const REPO_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("extractPurpose: takes the leading header comment's first line(s)", () => {
  const src = "// economy-kb — load + validate the economy Knowledge Base.\nimport x from 'y';\n";
  assert.equal(extractPurpose(src), "economy-kb — load + validate the economy Knowledge Base.");
});

test("extractPurpose: finds a header that sits below the import block", () => {
  const src =
    'import { x } from "node:url";\n\n// Per-task-type model tiers. The split:\nconst A = 1;\n';
  assert.equal(extractPurpose(src), "Per-task-type model tiers. The split:");
});

test("extractPurpose: skips a shebang and a self-path line, joins a continuation line", () => {
  const src =
    "#!/usr/bin/env node\n// .playdreams/scripts/foo-bar.mjs\n" +
    "// Does the thing across\n// two lines. More detail here.\n";
  const want = "Does the thing across two lines. More detail here.";
  assert.equal(extractPurpose(src, "foo-bar.mjs"), want);
});

test("extractPurpose: missing or too-short headers report null (never silently indexed)", () => {
  assert.equal(extractPurpose('import x from "y";\nconst a = 1;\n'), null);
  assert.equal(extractPurpose("// short\ncode();\n"), null);
});

test("extractFlags: harvests --flag tokens from header comments, deduped", () => {
  const src = "// Usage: tool --check --out <p> --check\n// also --dry-run\nrun(process.argv);\n";
  assert.deepEqual(extractFlags(src), ["--check", "--out", "--dry-run"]);
});

test("groupOf: prefix clusters with >=2 members group; singletons fall to misc", () => {
  const counts = new Map([
    ["economy", 3],
    ["lonely", 1],
  ]);
  assert.equal(groupOf("economy-kb.mjs", counts), "economy");
  assert.equal(groupOf("lonely-tool.mjs", counts), "misc");
});

test("renderIndex: undocumented scripts are listed for fixing, never dropped", () => {
  const md = renderIndex({
    entries: [{ name: "a-one.mjs", purpose: "Does a thing for testing.", flags: ["--x"] }],
    undocumented: ["no-header.mjs"],
  });
  assert.match(md, /`a-one\.mjs`.*Does a thing for testing\./);
  assert.match(md, /Missing or unusable header comments/);
  assert.match(md, /- `no-header\.mjs`/);
});

test("committed scripts-index.md is in sync with the script headers (regen on drift)", () => {
  const committed = readFileSync(nodePath.join(REPO_ROOT, INDEX_REL), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  assert.equal(
    committed,
    buildIndex(REPO_ROOT),
    `${INDEX_REL} is stale — a script header changed without a regen. ` +
      "Fix: node .playdreams/scripts/scripts-index-build.mjs",
  );
});

test("shimDriver: a shim's entry guard names its -cli driver; the index row carries its flags", () => {
  assert.equal(
    shimDriver('if (x) {\n  import("./run-capture-cli.mjs").then((m) => m.main());\n}\n'),
    "run-capture-cli.mjs",
  );
  assert.equal(shimDriver('import { a } from "./lib/x.mjs";\n'), null);
  const row = buildIndex(REPO_ROOT)
    .split("\n")
    .find((l) => l.startsWith("| `run-capture.mjs`"));
  assert.match(row, /`--width` `--height` `--store-dims`/);
});
