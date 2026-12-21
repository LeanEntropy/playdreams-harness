import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_GITIGNORE_MARKER } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { migrate, planMoves, trackedSet } from "./migrate-layout.mjs";

function tmp() {
  return makeTempDir("ph-migrate-");
}
function write(root, rel, body = "x") {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
}

test("planMoves maps every legacy state path to its var/ home", () => {
  const root = tmp();
  try {
    write(root, ".civi/scope-state.json", "{}");
    write(root, ".jen/cost-ledger.jsonl");
    write(root, ".jen/taste/approved.jsonl");
    write(root, "tracking/model-runs.jsonl");
    write(root, "docs/companion/replies.events");
    write(root, "memory/2026-06-18.md");
    write(root, "docs/session-notes.md");

    const tos = planMoves(root)
      .map((m) => m.to)
      .sort();
    assert.deepEqual(tos, [
      ".playdreams/var/companion/replies.events",
      ".playdreams/var/jen/cost-ledger.jsonl",
      ".playdreams/var/jen/taste/approved.jsonl",
      ".playdreams/var/memory/2026-06-18.md",
      ".playdreams/var/memory/session-notes.md",
      ".playdreams/var/state/scope-state.json",
      ".playdreams/var/tracking/model-runs.jsonl",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planMoves is idempotent: a file already at the new location is not planned", () => {
  const root = tmp();
  try {
    write(root, ".civi/scope-state.json", "{}");
    write(root, ".playdreams/var/state/scope-state.json", "{}"); // newer, post-flip
    assert.equal(planMoves(root).length, 0, "new location wins; legacy not re-moved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migrate --apply moves state into var/, refreshes .gitignore, prunes empty legacy dirs", () => {
  const root = tmp();
  try {
    write(root, ".civi/scope-state.json", '{"stage":"intake"}');
    write(root, "tracking/model-runs.jsonl", "{}\n");
    writeFileSync(
      join(root, ".gitignore"),
      "Library/\n\n" + HARNESS_GITIGNORE_MARKER + "\n.civi/\ntracking/model-runs.jsonl\n",
    );

    const report = migrate({ root, apply: true });
    assert.ok(report.applied);
    assert.ok(existsSync(join(root, ".playdreams/var/state/scope-state.json")));
    assert.ok(existsSync(join(root, ".playdreams/var/tracking/model-runs.jsonl")));
    assert.ok(!existsSync(join(root, ".civi")), "empty legacy .civi/ pruned");

    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    assert.match(gi, /\.playdreams\/var\/state\//);
    assert.ok(!/^\.civi\/$/m.test(gi), "old .civi/ ignore line gone");
    assert.match(gi, /Library\//, "user lines preserved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migrate prunes emptied legacy SUBdirs too (docs/companion/assets/)", () => {
  const root = tmp();
  try {
    write(root, "docs/companion/index.html", "<html>");
    write(root, "docs/companion/assets/companion.css", "/* */");
    write(root, "docs/companion/replies.events", "{}\n");
    migrate({ root, apply: true });
    assert.ok(
      !existsSync(join(root, "docs/companion")),
      "emptied docs/companion (and assets/) fully pruned",
    );
    assert.ok(existsSync(join(root, ".playdreams/var/companion/assets/companion.css")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migrate never clobbers a newer post-flip file at the new location", () => {
  const root = tmp();
  try {
    write(root, ".civi/scope-state.json", '{"old":true}');
    write(root, ".playdreams/var/state/scope-state.json", '{"new":true}');
    migrate({ root, apply: true });
    assert.match(
      readFileSync(join(root, ".playdreams/var/state/scope-state.json"), "utf8"),
      /"new":true/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migrate leaves a nested Unity project untouched (Codex #10)", () => {
  const root = tmp();
  try {
    write(root, ".civi/scope-state.json", "{}");
    // Unity project nested one level down — none of these are harness state.
    write(root, "unity-game/Assets/Game.cs", "class Game {}");
    write(root, "unity-game/Assets/Game.cs.meta", "guid: 123");
    write(root, "unity-game/Packages/manifest.json", "{}");
    write(root, "unity-game/Library/Bee/x.bin", "bin");

    migrate({ root, apply: true });
    for (const rel of [
      "unity-game/Assets/Game.cs",
      "unity-game/Assets/Game.cs.meta",
      "unity-game/Packages/manifest.json",
      "unity-game/Library/Bee/x.bin",
    ]) {
      assert.ok(existsSync(join(root, rel)), `${rel} must be untouched`);
    }
    assert.ok(existsSync(join(root, ".playdreams/var/state/scope-state.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tracked files migrate via git mv (Codex #8)", () => {
  const root = tmp();
  try {
    const git = (...a) => execFileSync("git", a, { windowsHide: true, cwd: root, stdio: "ignore" });
    git("init", "-q");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    write(root, "tracking/harness-insights.jsonl", "{}\n"); // tracked (not gitignored)
    git("add", "-A");
    git("commit", "-qm", "seed");

    assert.ok(trackedSet(root).has("tracking/harness-insights.jsonl"));
    const report = migrate({ root, apply: true });
    assert.ok(report.gitMoved >= 1, "tracked file moved via git mv");
    assert.ok(existsSync(join(root, ".playdreams/var/tracking/harness-insights.jsonl")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The trigger for ALREADY-RELEASED updaters: they run `migrate-layout.mjs --apply` from their own
// CLI tail after the new tree is in place, so the installed migrate-layout chains post-update.mjs.
test("--apply chains the installed post-update runner unless PD_POST_STEPS_CHILD=1", () => {
  const cli = join(import.meta.dirname, "migrate-layout.mjs");
  for (const child of [false, true]) {
    const root = tmp();
    write(
      root,
      ".playdreams/harness-version.json",
      JSON.stringify({ version: "2.0.0", commit: "c2" }),
    );
    const env = { ...process.env, PD_POST_STEPS_CHILD: child ? "1" : "" };
    delete env.NODE_TEST_CONTEXT;
    if (!child) delete env.PD_POST_STEPS_CHILD;
    // Already on the var/ layout: the early "nothing to do" exit is the path a real update takes.
    execFileSync(process.execPath, [cli, root, "--apply"], {
      windowsHide: true,
      cwd: root,
      stdio: "ignore",
      env,
    });
    const stamp = join(root, ".playdreams/var/state/post-steps.json");
    assert.equal(existsSync(stamp), !child, `child=${child}`);
    if (!child) assert.equal(JSON.parse(readFileSync(stamp, "utf8")).commit, "c2");
  }
});
