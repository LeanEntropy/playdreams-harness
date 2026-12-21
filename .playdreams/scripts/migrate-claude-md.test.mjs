import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashContent } from "./install-into.mjs";
import { TRACK_CLAUDE_MARKER } from "./lib/engine-track.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { IMPORT_LINE, migrationStatus, verifyMigration } from "./migrate-claude-md.mjs";

test("migrationStatus detects an already-split file", () => {
  assert.equal(migrationStatus(`# x\n${IMPORT_LINE}\n`), "already-split");
});
test("migrationStatus flags a legacy monolithic file", () => {
  assert.equal(migrationStatus("# Game Project\n(all doctrine inline)\n"), "legacy");
});
test("migrationStatus handles a missing file", () => {
  assert.equal(migrationStatus(null), "no-claude-md");
});
test("migrationStatus on a track engine: track-ok / track-missing, never legacy", () => {
  const track = { commands: [] };
  assert.equal(migrationStatus(`# G\n${TRACK_CLAUDE_MARKER} -->\n`, { track }), "track-ok");
  assert.equal(
    migrationStatus("# Game Project\n(all doctrine inline)\n", { track }),
    "track-missing",
  );
  assert.equal(migrationStatus(`# x\n${IMPORT_LINE}\n`, { track }), "track-missing");
  assert.equal(migrationStatus(null, { track }), "no-claude-md");
  assert.equal(migrationStatus("# Game Project\n"), "legacy", "no track: unchanged");
});

function fixtureRoot({
  importLine = true,
  routing = true,
  doctrine = "DOCTRINE\n",
  stockHasDoctrine = true,
} = {}) {
  const root = makeTempDir("mig-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  let claude = "# Game Project\n";
  if (routing) claude += "<!-- GENERATED:model-routing -->\n<!-- /GENERATED:model-routing -->\n";
  if (importLine) claude += `${IMPORT_LINE}\n`;
  writeFileSync(join(root, "CLAUDE.md"), claude);
  writeFileSync(join(root, ".playdreams", "harness-doctrine.md"), doctrine);
  const stock = stockHasDoctrine
    ? { ".playdreams/harness-doctrine.md": [hashContent(doctrine)] }
    : {};
  writeFileSync(join(root, ".playdreams", "stock-hashes.json"), JSON.stringify(stock));
  return root;
}

test("verifyMigration passes a well-formed split", () => {
  const { ok, problems } = verifyMigration({ root: fixtureRoot() });
  assert.deepEqual(problems, []);
  assert.equal(ok, true);
});
test("verifyMigration fails when the @import line is missing", () => {
  const { ok, problems } = verifyMigration({ root: fixtureRoot({ importLine: false }) });
  assert.equal(ok, false);
  assert.ok(problems.some((p) => /import/i.test(p)));
});
test("verifyMigration fails when the routing markers were dropped", () => {
  const { ok, problems } = verifyMigration({ root: fixtureRoot({ routing: false }) });
  assert.equal(ok, false);
  assert.ok(problems.some((p) => /routing/i.test(p)));
});
test("verifyMigration fails when the doctrine file diverges from stock", () => {
  const { ok, problems } = verifyMigration({ root: fixtureRoot({ stockHasDoctrine: false }) });
  assert.equal(ok, false);
  assert.ok(problems.some((p) => /stock|modified/i.test(p)));
});

// --- CLI --------------------------------------------------------------------------------------

const CLI = fileURLToPath(new URL("./migrate-claude-md.mjs", import.meta.url));

function runCli(root, extra = []) {
  return spawnSync(process.execPath, [CLI, ...extra], {
    windowsHide: true,
    cwd: root,
    encoding: "utf8",
  });
}

test("CLI --check: a bare @-import line reports already-split (exit 0)", () => {
  const root = makeTempDir("mig-cli-");
  try {
    writeFileSync(join(root, "CLAUDE.md"), "# x\n@.playdreams/harness-doctrine.md\n");
    const r = runCli(root, ["--check"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /already-split/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI --verify: a well-formed split exits 0", () => {
  const root = fixtureRoot();
  try {
    const r = runCli(root, ["--verify"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI --verify: a fixture missing the import line exits 1", () => {
  const root = fixtureRoot({ importLine: false });
  try {
    const r = runCli(root, ["--verify"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
