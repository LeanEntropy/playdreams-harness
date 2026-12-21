import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  captureSnapshot,
  collectMetadataFiles,
  lastMetadataPublish,
  ledgerPath,
  publishGate,
  readLedger,
  recordPublish,
  recordPublishResult,
  snapshotId,
  treeHash,
} from "./publish-ledger.mjs";
import { ledgerRootFor } from "./publish-ledger-root.mjs";

const PLAY_META = "fastlane/metadata/android";

// A minimal Play listing tree: text (copied verbatim into a snapshot) + an image (hash only).
function seedListing(root, { title = "My Game", shot = "shot-a" } = {}) {
  const loc = join(root, PLAY_META, "en-US");
  mkdirSync(join(loc, "images", "phoneScreenshots"), { recursive: true });
  writeFileSync(join(loc, "title.txt"), title);
  writeFileSync(join(loc, "full_description.txt"), "A full description.");
  writeFileSync(join(loc, "images", "phoneScreenshots", "1.png"), Buffer.from(shot, "utf8"));
  return loc;
}

function tmpRoot() {
  return makeTempDir("publish-ledger-");
}

test("collectMetadataFiles walks the tree, classifies text vs image, and sorts stably", () => {
  const root = tmpRoot();
  try {
    seedListing(root);
    const files = collectMetadataFiles(join(root, PLAY_META));
    assert.deepEqual(
      files.map((f) => f.rel),
      ["en-US/full_description.txt", "en-US/images/phoneScreenshots/1.png", "en-US/title.txt"],
    );
    assert.equal(files.find((f) => f.rel.endsWith("title.txt")).kind, "text");
    assert.equal(files.find((f) => f.rel.endsWith("1.png")).kind, "image");
    assert.ok(files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));
    // An absent tree is a normal state, not a crash.
    assert.deepEqual(collectMetadataFiles(join(root, "nope")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("treeHash changes when any file's content changes, and is order-independent", () => {
  const a = [
    { rel: "b.txt", sha256: "22" },
    { rel: "a.txt", sha256: "11" },
  ];
  const same = [...a].reverse();
  // Same set, listed in a different order → the caller sorts, so hash equality is about CONTENT.
  const sorted = (l) => [...l].sort((x, y) => (x.rel < y.rel ? -1 : 1));
  assert.equal(treeHash(sorted(a)), treeHash(sorted(same)));
  assert.notEqual(treeHash(sorted(a)), treeHash(sorted([{ rel: "a.txt", sha256: "99" }, a[0]])));
});

test("captureSnapshot copies text verbatim, records images by hash, writes a manifest", () => {
  const root = tmpRoot();
  try {
    seedListing(root, { title: "Example Puzzle" });
    const snap = captureSnapshot({
      root,
      metadataRoot: root,
      dirs: [PLAY_META],
      store: "play",
      track: "internal",
    });
    assert.equal(snap.ok, true);
    assert.equal(snap.fileCount, 3);
    assert.equal(snap.textCopied, 2, "both .txt files are copied; the .png is hash-only");
    const copied = join(snap.dir, "text", PLAY_META, "en-US", "title.txt");
    assert.equal(readFileSync(copied, "utf8"), "Example Puzzle");
    assert.equal(
      existsSync(join(snap.dir, "text", PLAY_META, "en-US", "images", "phoneScreenshots", "1.png")),
      false,
      "images are never copied — a snapshot must stay committable",
    );
    const man = JSON.parse(readFileSync(join(snap.dir, "manifest.json"), "utf8"));
    assert.equal(man.treeHash, snap.treeHash);
    assert.equal(man.files.length, 3);
    assert.ok(man.files.every((f) => f.sha256));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("captureSnapshot fails (does not throw) when there is no listing tree to snapshot", () => {
  const root = tmpRoot();
  try {
    const snap = captureSnapshot({
      root,
      metadataRoot: root,
      dirs: [PLAY_META],
      store: "play",
      track: "internal",
    });
    assert.equal(snap.ok, false);
    assert.match(snap.reason, /no listing files found/);
    assert.equal(existsSync(join(root, ".playdreams", "var", "dani", "publish-snapshots")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("captureSnapshot with write:false resolves the hash but leaves nothing on disk", () => {
  const root = tmpRoot();
  try {
    seedListing(root);
    const dry = captureSnapshot({
      root,
      metadataRoot: root,
      dirs: [PLAY_META],
      store: "play",
      track: "internal",
      write: false,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.written, false);
    assert.equal(dry.dir, null);
    assert.ok(dry.treeHash);
    assert.equal(existsSync(join(root, ".playdreams", "var", "dani", "publish-snapshots")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second snapshot with the same id gets a new dir — snapshots are never overwritten", () => {
  const root = tmpRoot();
  try {
    seedListing(root);
    const opts = { root, metadataRoot: root, dirs: [PLAY_META], store: "play", track: "internal" };
    const one = captureSnapshot({ ...opts, id: "fixed" });
    const two = captureSnapshot({ ...opts, id: "fixed" });
    assert.equal(one.id, "fixed");
    assert.equal(two.id, "fixed-2");
    assert.notEqual(one.dir, two.dir);
    assert.ok(
      existsSync(join(one.dir, "manifest.json")) && existsSync(join(two.dir, "manifest.json")),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("publishGate is fail-closed for a metadata publish and open for a binary-only push", () => {
  const bad = { ok: false, reason: "no listing files found" };
  const good = { ok: true, id: "x", treeHash: "abc" };
  // The whole point: no snapshot ⇒ no metadata publish.
  const blocked = publishGate({ publishMetadata: true, snapshot: bad });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /before-push snapshot/);
  assert.equal(publishGate({ publishMetadata: true, snapshot: null }).ok, false);
  assert.equal(publishGate({ publishMetadata: true, snapshot: good }).ok, true);
  // A binary-only push ships no listing bytes — a failed snapshot is recorded, never a blocker.
  assert.equal(publishGate({ publishMetadata: false, snapshot: bad }).ok, true);
  // A rehearsal sends nothing.
  assert.equal(publishGate({ publishMetadata: true, snapshot: bad, dryRun: true }).ok, true);
});

test("recordPublish + recordPublishResult append two linked rows; the ledger is append-only", () => {
  const root = tmpRoot();
  try {
    seedListing(root);
    const snap = captureSnapshot({
      root,
      metadataRoot: root,
      dirs: [PLAY_META],
      store: "play",
      track: "internal",
    });
    const row = recordPublish({
      root,
      store: "play",
      track: "internal",
      mode: "upload",
      flow: "update",
      publishMetadata: false,
      artifactPath: "/x/game.aab",
      artifactHash: "deadbeef",
      rollout: 0.1,
      command: "bundle exec fastlane supply …",
      snapshot: snap,
      actor: "dani",
    });
    recordPublishResult({ root, id: row.id, status: "uploaded", exit: 0 });
    const rows = readLedger(root);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].kind, "publish");
    assert.equal(rows[1].kind, "result");
    assert.equal(rows[0].id, rows[1].id, "the result row links to its push by id");
    assert.equal(rows[0].publishMetadata, false);
    assert.equal(rows[0].artifact.sha256, "deadbeef");
    assert.equal(rows[0].metadata.treeHash, snap.treeHash);
    assert.equal(rows[0].metadata.files.length, 3, "every file sent is hashed in the record");
    assert.equal(rows[0].metadata.snapshotId, snap.id);
    // Append-only: a second push does not rewrite the first.
    recordPublish({ root, store: "play", track: "production", mode: "promote", snapshot: snap });
    assert.equal(readLedger(root).length, 3);
    assert.equal(readFileSync(ledgerPath(root), "utf8").trim().split("\n").length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordPublish records the snapshot FAILURE rather than pretending there was one", () => {
  const root = tmpRoot();
  try {
    const row = recordPublish({
      root,
      store: "play",
      track: "internal",
      mode: "upload",
      snapshot: { ok: false, reason: "no listing files found" },
    });
    assert.equal(row.metadata.treeHash, null);
    assert.equal(row.metadata.error, "no listing files found");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lastMetadataPublish finds the last real listing push — the state to diff an overwrite against", () => {
  const root = tmpRoot();
  try {
    seedListing(root, { title: "v1" });
    const snapA = captureSnapshot({
      root,
      metadataRoot: root,
      dirs: [PLAY_META],
      store: "play",
      track: "production",
      id: "a",
    });
    recordPublish({
      root,
      store: "play",
      track: "production",
      mode: "upload",
      publishMetadata: true,
      snapshot: snapA,
    });
    // A later BINARY-only push must not shadow it — that is exactly the distinction the ledger exists for.
    recordPublish({
      root,
      store: "play",
      track: "internal",
      mode: "upload",
      publishMetadata: false,
      snapshot: snapA,
    });
    // Nor does a rehearsal.
    recordPublish({
      root,
      store: "play",
      track: "production",
      mode: "upload",
      publishMetadata: true,
      dryRun: true,
      snapshot: snapA,
    });
    const last = lastMetadataPublish(root, "play");
    assert.equal(last.metadata.snapshotId, "a");
    assert.equal(last.track, "production");
    assert.equal(lastMetadataPublish(root, "apple"), null);
    assert.equal(lastMetadataPublish(tmpdir() + path.sep + "definitely-not-a-project-xyz"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("snapshotId is filesystem-safe and carries store + track", () => {
  const id = snapshotId("play", "internal", new Date("2026-08-13T10:15:00.000Z"));
  assert.equal(id, "20260813T101500Z-play-internal");
  assert.match(snapshotId("play", "some/weird track", new Date()), /-play-some_weird_track$/);
});

// ── B22 / I044: the ledger lives at the REPO root, never under the game dir ────────────────────────
test("ledgerRootFor: --project Game resolves the ledger + snapshots to the repo root", () => {
  const repo = makeTempDir("ledger-root-");
  mkdirSync(join(repo, ".playdreams"), { recursive: true });
  // A gameDir layout DECLARES its game dir; only that dir (or the harness root) is claimed.
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  const game = join(repo, "Game");
  mkdirSync(game, { recursive: true });
  assert.equal(ledgerRootFor(game), path.resolve(repo));
  assert.equal(ledgerRootFor(repo), path.resolve(repo), "the single-root layout is unchanged");
  assert.equal(ledgerPath(ledgerRootFor(game)), ledgerPath(path.resolve(repo)));
});

test("ledgerRootFor: a project with no harness above it keeps its own root", () => {
  const lone = makeTempDir("ledger-lone-");
  assert.equal(ledgerRootFor(lone), path.resolve(lone));
});

test("ledgerRootFor: a dir under a harness that does not claim it keeps its own root", () => {
  // The regression: a temp project under a gameDir "." checkout (the suite temp root) was climbed
  // out of, and the ledger landed in the harness repo instead of the project.
  const repo = makeTempDir("ledger-unclaimed-");
  mkdirSync(join(repo, ".playdreams"), { recursive: true });
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "." }));
  const nested = join(repo, ".tmp", "proj");
  mkdirSync(nested, { recursive: true });
  assert.equal(ledgerRootFor(nested), path.resolve(nested));
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  assert.equal(ledgerRootFor(nested), path.resolve(nested), "outside the declared gameDir");
  mkdirSync(join(repo, "Game", "sub"), { recursive: true });
  assert.equal(ledgerRootFor(join(repo, "Game", "sub")), path.resolve(repo), "inside it");
});
