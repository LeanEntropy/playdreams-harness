import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { bump } from "../dev-failures.mjs";
import { COST_LEDGER, FEATURE_VERIFY } from "../paths.mjs";
import { appendEvent } from "../sprite-studio-ledger.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { gitHeadSha } from "./git-head.mjs";
import {
  deriveGameFields,
  deriveKnownIssue,
  deriveLastVerified,
  deriveLaunch,
  deriveSpend,
} from "./handoff-game.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof text === "string" ? text : JSON.stringify(text));
};
const project = (engine, gameDir = "game") => {
  const root = makeTempDir("ph-hgame-");
  put(root, ".playdreams/config.json", { engine, gameDir });
  return root;
};

test("an empty project yields no game fields at all — nothing is invented", () => {
  assert.deepEqual(deriveGameFields(makeTempDir("ph-hgame-empty-"), { engine: "godot" }), {});
});

test("launch comes from the engine's own project files, per engine", () => {
  const g = project("godot");
  assert.equal(deriveLaunch(g), null, "no project.godot -> no launch");
  put(g, "game/project.godot", '[application]\nrun/main_scene="res://scenes/main.tscn"\n');
  assert.equal(deriveLaunch(g), "godot --path game (main res://scenes/main.tscn)");

  const w = project("web", "proto");
  put(w, "proto/package.json", {
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
  });
  assert.equal(deriveLaunch(w), "cd proto && npm run dev; build: npm run build && npm run preview");

  const u = project("unity", "U");
  put(u, "U/ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.30f1\n");
  put(
    u,
    "U/ProjectSettings/EditorBuildSettings.asset",
    "  - enabled: 1\n    path: Assets/Scenes/Main.unity\n",
  );
  assert.equal(
    deriveLaunch(u),
    "open U in Unity 6000.0.30f1, press Play (Assets/Scenes/Main.unity)",
  );
});

const verifyRecord = (root, revision, head) =>
  put(root, FEATURE_VERIFY, {
    smoke: {
      ok: true,
      featureId: "F-2",
      ranAt: "2026-12-17T10:00:00.000Z",
      provenance: { revision, head },
    },
    tests: { passed: 12, total: 12, featureId: "F-2", ranAt: "2026-12-17T09:58:00.000Z" },
    capture: { featureId: "F-1", ranAt: "2026-12-10T08:00:00.000Z" },
  });

test("lastVerified: newest record's feature, what ran for it, when, and the build it bound to", () => {
  const root = project("godot");
  verifyRecord(root, "abcdef0123456789", "1234567890ab");
  const v = deriveLastVerified(root, {
    currentRevision: "abcdef0123456789",
    currentHead: "1234567890ab",
  });
  assert.equal(v, "F-2: smoke ok, tests 12/12 · 2026-12-17 10:00Z · @12345678");
});

test("lastVerified is marked STALE when the source or HEAD differs from the verified build", () => {
  const root = project("godot");
  verifyRecord(root, "abcdef0123456789", "1234567890ab");
  assert.match(
    deriveLastVerified(root, { currentRevision: "ffff", currentHead: "1234567890ab" }),
    /STALE: source changed since$/,
  );
  assert.match(
    deriveLastVerified(root, { currentRevision: "abcdef0123456789", currentHead: "999999999999" }),
    /STALE: HEAD moved$/,
  );
  verifyRecord(root, undefined, undefined);
  assert.match(deriveLastVerified(root, {}), /unbound: no build fingerprint$/);
});

test("spend keeps billed, held, unsettled and unpriced apart, for this month only", () => {
  const root = makeTempDir("ph-hgame-spend-");
  const now = new Date("2026-12-17T12:00:00.000Z");
  assert.equal(deriveSpend(root, { now }), null, "no ledger rows -> no field");
  const store = join(root, STORE_REL);
  mkdirSync(join(store, "ledger"), { recursive: true });
  const reserve = (op, t, usd) =>
    appendEvent(store, { op, t, kind: "reserved", usd, items: ["i"] });
  reserve("old", "2026-11-30T00:00:00.000Z", 9);
  appendEvent(store, {
    op: "old",
    t: "2026-11-30T00:01:00.000Z",
    kind: "charged",
    item: "i",
    usd: 9,
  });
  reserve("a", "2026-12-02T00:00:00.000Z", 0.5);
  appendEvent(store, {
    op: "a",
    t: "2026-12-02T00:01:00.000Z",
    kind: "charged",
    item: "i",
    usd: 0.4,
  });
  reserve("b", "2026-12-03T00:00:00.000Z", 0.25);
  reserve("c", "2026-12-04T00:00:00.000Z", 0.1);
  appendEvent(store, { op: "c", t: "2026-12-04T00:01:00.000Z", kind: "submitted", items: ["i"] });
  put(
    root,
    COST_LEDGER,
    `${JSON.stringify({ ts: "2026-12-05T00:00:00.000Z", provider: "x", estCostUsd: null })}\n` +
      `${JSON.stringify({ ts: "2026-11-05T00:00:00.000Z", provider: "x", estCostUsd: null })}\n`,
  );
  assert.equal(
    deriveSpend(root, { now }),
    "2026-12: billed $0.40 · held $0.25 · unsettled $0.10 · 1 unpriced",
  );
});

test("knownIssue comes only from a recorded dev-failures signature", () => {
  const root = makeTempDir("ph-hgame-issue-");
  assert.equal(deriveKnownIssue(root), null);
  const file = join(root, ".playdreams/var/state/dev-failures.json");
  bump("F-2", { file });
  assert.equal(deriveKnownIssue(root), null, "a bump without a signature records no issue");
  bump("F-2", { file, signature: "expected 3 got 2", check: "test_jump", runner: "gut" });
  bump("F-2", { file, signature: "expected 3 got 2", check: "test_jump", runner: "gut" });
  assert.equal(
    deriveKnownIssue(root),
    "F-2: gut | test_jump | assertion | expected 3 got 2 (x3, repeat HALT)",
  );
});

test("gitHeadSha reads HEAD through a loose ref, packed-refs and a detached HEAD", () => {
  const root = makeTempDir("ph-hgame-git-");
  const sha = "a".repeat(40);
  put(root, ".git/HEAD", "ref: refs/heads/main\n");
  assert.equal(gitHeadSha(root), null, "an unresolvable ref is null, never a guess");
  put(root, ".git/packed-refs", `# pack-refs\n${sha} refs/heads/main\n`);
  assert.equal(gitHeadSha(root), sha);
  put(root, ".git/refs/heads/main", `${"b".repeat(40)}\n`);
  assert.equal(gitHeadSha(root), "b".repeat(40));
  put(root, ".git/HEAD", `${"c".repeat(40)}\n`);
  assert.equal(gitHeadSha(root), "c".repeat(40));
  assert.equal(gitHeadSha(makeTempDir("ph-hgame-nogit-")), null);
});
