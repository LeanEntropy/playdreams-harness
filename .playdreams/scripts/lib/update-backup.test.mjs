// What an update does to an edited file outside the managed scopes, through the real install().
// @policy-exempt: installer unit tests on a small real tree; the full suite runs them
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { install, STOCK_HASHES_PATH } from "../install-into.mjs";
import { hashManaged } from "./managed-hash.mjs";
import { get, put, text } from "./studio-protect-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { BACKUP_DIR, backUp } from "./update-backup.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
const SERVER = ".playdreams/mcp-servers/s/index.js";
const HELPER = ".playdreams/code-templates/kit/popup.gd";
const BMAD = "_bmad/x.md";
const PNG = ".playdreams/mcp-servers/s/logo.png";
const HOMED = ".playdreams/LICENSE"; // where the harness's own licence lands
const FILES = [SERVER, HELPER, BMAD, PNG, "LICENSE"];
const MERGEABLE = [
  ".playdreams/economy-kb/genre-map.json",
  ".playdreams/store-specs/play.json",
  ".playdreams/economy-presets/idle.json",
  ".playdreams/ui-schemas/ui-spec.json",
  ".playdreams/genre-ids.json",
];
const v1 = (rel) =>
  rel === PNG ? Buffer.from([0x89, 0x50, 0xff, 1]) : `{ "v": 1, "f": "${rel}" }\n`;
const v2 = (rel) =>
  rel === PNG ? Buffer.from([0x89, 0x50, 0xff, 2]) : `{ "v": 2, "f": "${rel}" }\n`;
const BIN_EDIT = Buffer.from([0x89, 0x50, 0xfe, 0x0d, 0x0a, 0xff]);

function trees({ known = true } = {}) {
  const src = makeTempDir("backup-src-");
  const proj = makeTempDir("backup-proj-");
  const all = [...FILES, ...MERGEABLE];
  const hashes = {};
  for (const rel of all) {
    put(src, rel, v2(rel));
    put(proj, rel === "LICENSE" ? HOMED : rel, v1(rel));
    if (known) hashes[rel] = [v1(rel), v2(rel)].map((d) => hashManaged(rel, d));
  }
  put(src, STOCK_HASHES_PATH, JSON.stringify(hashes));
  put(
    src,
    ".playdreams/template-manifest.json",
    JSON.stringify({ templateVersion: "2.0.0", managed: { files: all, directories: [] } }),
  );
  return { src, proj };
}
function run({ src, proj }, opts = {}) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    const report = install({ sourceRoot: src, targetRoot: proj, ...opts });
    return { report, out: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

test("an edited vendored, template or binary file is replaced after a named byte copy", () => {
  const t = trees();
  const edits = {
    [SERVER]: "// mine\r\n",
    [HELPER]: "# mine\n",
    [BMAD]: "mine\n",
    [PNG]: BIN_EDIT,
  };
  for (const [rel, data] of Object.entries(edits)) put(t.proj, rel, data);
  const { report, out } = run(t);
  assert.deepEqual(report.backedUp.map((b) => b.file).sort(), Object.keys(edits).sort());
  for (const [rel, data] of Object.entries(edits)) {
    const at = `${BACKUP_DIR}/2.0.0/${rel}`;
    assert.deepEqual(get(t.proj, at), Buffer.from(data), `${rel}: your bytes`);
    assert.deepEqual(get(t.proj, rel), Buffer.from(v2(rel)), `${rel}: the release's bytes`);
    assert.ok(out.includes(at), `${rel} is named`);
  }
});

test("an edited data file is kept beside the new one, never replaced", () => {
  const t = trees();
  for (const rel of MERGEABLE) put(t.proj, rel, '{ "mine": true }\n');
  const { report } = run(t);
  assert.deepEqual([...report.customizedManaged].sort(), [...MERGEABLE].sort());
  for (const rel of MERGEABLE) {
    assert.equal(text(t.proj, rel), '{ "mine": true }\n');
    assert.equal(text(t.proj, `${rel}.harness-new`), v2(rel));
  }
  assert.ok(!existsSync(join(t.proj, BACKUP_DIR)));
});

test("nothing edited: old originals are replaced silently and no backup folder appears", () => {
  const t = trees();
  const { report, out } = run(t);
  assert.equal(text(t.proj, SERVER), v2(SERVER));
  assert.deepEqual([report.backedUp, report.backupFailed], [[], []]);
  assert.ok(!existsSync(join(t.proj, BACKUP_DIR)));
  assert.doesNotMatch(out, /backed up/);
});

test("a file with no known original counts as edited; legal texts are plain copies", () => {
  const t = trees({ known: false });
  const { report } = run(t);
  assert.deepEqual(report.backedUp.map((b) => b.file).sort(), [SERVER, HELPER, BMAD, PNG].sort());
  assert.equal(text(t.proj, HOMED), v2("LICENSE"));
});

test("no copy possible: the old file stays and the message says so", () => {
  const t = trees();
  put(t.proj, SERVER, "// mine\n");
  put(t.proj, BACKUP_DIR, "a file where the folder belongs");
  const { report, out } = run(t);
  assert.equal(text(t.proj, SERVER), "// mine\n");
  assert.deepEqual(
    report.backupFailed.map((b) => b.file),
    [SERVER],
  );
  assert.ok(!report.copied.includes(SERVER));
  assert.match(out, /NOT updated: 1 file/);
  assert.ok(out.includes(SERVER));
});

test("a dry run names the copies and writes none", () => {
  const t = trees();
  put(t.proj, SERVER, "// mine\n");
  const { report, out } = run(t, { dryRun: true });
  assert.equal(report.backedUp.length, 1);
  assert.match(out, /would back up/);
  assert.equal(text(t.proj, SERVER), "// mine\n");
  assert.ok(!existsSync(join(t.proj, BACKUP_DIR)));
});

test("a second, different edit never overwrites the first backup", () => {
  const targetRoot = makeTempDir("backup-twice-");
  const put2 = (data) => backUp({ targetRoot, version: "2.0.0", rel: BMAD, data }).at;
  const first = put2("one\n");
  assert.equal(put2("one\n"), first, "the same bytes need no second copy");
  assert.equal(put2("two\n"), `${first}.1`);
  assert.equal(text(targetRoot, first), "one\n");
});

test("--adopt-all still copies an edited vendored file before replacing it", () => {
  const t = trees();
  put(t.proj, SERVER, "// mine\n");
  run(t, { force: true });
  assert.equal(text(t.proj, SERVER), v2(SERVER));
  assert.equal(text(t.proj, `${BACKUP_DIR}/2.0.0/${SERVER}`), "// mine\n");
});
