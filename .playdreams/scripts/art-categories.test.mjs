// G2: gallery categories (plan 2026-11-20 §4.2-4.4, §10) and the artStudio.excludeDirs config (Q2).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  CATEGORIES,
  categoriesOf,
  ignoredMarketingDirs,
  legacyCategory,
  marketingDirs,
} from "./art-categories.mjs";
import {
  classifyLocation,
  DEFAULT_MARKETING_DIRS,
  locationContext,
} from "./art-registry-media.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("CATEGORIES and legacy location mapping", () => {
  assert.deepEqual(CATEGORIES, [
    "",
    "game",
    "marketing",
    "progress",
    "starred",
    "nosource",
    "agent",
    "screenshots",
  ]);
  assert.equal(legacyCategory("build"), "game");
  assert.equal(legacyCategory("marketing"), "marketing");
  assert.equal(legacyCategory("wip"), "");
  assert.equal(legacyCategory("studio"), "");
  assert.equal(legacyCategory(undefined), "");
});

test("marketingDirs: defaults, config override, entries inside gameDir ignored", () => {
  assert.deepEqual(DEFAULT_MARKETING_DIRS, [
    "art/marketing",
    "fastlane",
    "store-bundle",
    "docs/marketing",
  ]);
  assert.deepEqual(marketingDirs(null, "Game"), DEFAULT_MARKETING_DIRS);
  assert.deepEqual(marketingDirs({ artStudio: {} }, "Game"), DEFAULT_MARKETING_DIRS);
  const cfg = {
    artStudio: { marketingDirs: ["promo/", "Game/store", "Game", "../out", "/abs", ""] },
  };
  assert.deepEqual(marketingDirs(cfg, "Game"), ["promo"]);
  assert.deepEqual(ignoredMarketingDirs(cfg, "Game"), ["Game/store", "Game"]);
  assert.deepEqual(ignoredMarketingDirs(null, "Game"), []);
});

test("categoriesOf: marketing outside gameDir only, not exclusive with in game + in progress", () => {
  const marketing = marketingDirs(null, "Game");
  const none = { inGame: false };
  assert.deepEqual(
    categoriesOf({ rel: "art/marketing/a.png", scope: none, marketing, gameDir: "Game" }),
    { inGame: false, marketing: true, inProgress: false },
  );
  assert.equal(categoriesOf({ rel: "fastlane/x/b.png", marketing }).marketing, true);
  assert.equal(categoriesOf({ rel: "art/marketingx/b.png", marketing }).marketing, false);
  assert.equal(categoriesOf({ rel: "art/ui/wip/c.png", marketing }).marketing, false);
  const inside = marketingDirs({ artStudio: { marketingDirs: ["Game/store"] } }, "Game");
  assert.equal(categoriesOf({ rel: "Game/store/s.png", marketing: inside }).marketing, false);
  // An ancestor of the game dir as a marketing dir still never claims a game-dir path.
  const art = { marketing: ["art"], gameDir: "art/game" };
  assert.equal(categoriesOf({ rel: "art/game/s.png", ...art }).marketing, false);
  assert.equal(categoriesOf({ rel: "art/promo/s.png", ...art }).marketing, true);
  const both = categoriesOf({
    rel: "Game/art/a.png",
    scope: { inGame: true },
    marketing,
    pending: new Set(["Game/art/a.png"]),
    gameDir: "Game",
  });
  assert.deepEqual(both, { inGame: true, marketing: false, inProgress: true });
  assert.equal(categoriesOf({ rel: "x.png", pending: true }).inProgress, true);
  assert.equal(categoriesOf({ rel: "x.png", pending: (r) => r === "x.png" }).inProgress, true);
  assert.equal(categoriesOf({ rel: "x.png", scope: true }).inGame, true);
});

test("artStudio.excludeDirs excludes repo-relative dirs; test folders stay excluded (Q1)", () => {
  const root = makeTempDir("g2-cat-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({
      gameDir: "Game",
      gameDirMode: "subdir",
      artStudio: { excludeDirs: ["dev/.attic/", "../escape", "", 7] },
    }),
  );
  const ctx = locationContext(root);
  assert.deepEqual(ctx.excludeDirs, ["dev/.attic"]);
  assert.equal(classifyLocation("dev/.attic/worktrees/w1/a.png", ctx), "excluded");
  assert.equal(classifyLocation("dev/.attic", ctx), "excluded");
  assert.equal(classifyLocation("dev/.atticx/a.png", ctx), "wip");
  assert.equal(classifyLocation("dev/a.png", ctx), "wip");
  assert.equal(classifyLocation("Game/tests/a.png", ctx), "excluded");
  assert.equal(classifyLocation("Game/a.png", ctx), "build");
  assert.equal(classifyLocation("art/marketing/a.png", ctx), "marketing");
});
