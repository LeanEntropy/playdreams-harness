// ledgerRootFor follows links to the REAL directory (Wave 3 terra review): a `--project` that is a
// junction / symlink to a declared Game/ dir resolves to the real harness root, never to the link's
// lexical parents (which would put .playdreams/var/dani inside the self-contained game dir).
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ledgerRootFor } from "./publish-ledger-root.mjs";

function linkTo(target, link) {
  try {
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch (e) {
    if (e.code === "EPERM") return false;
    throw e;
  }
}

test("a link to the declared Game dir resolves to the real harness root", (t) => {
  const repo = makeTempDir("ledger-real-");
  mkdirSync(path.join(repo, ".playdreams"), { recursive: true });
  writeFileSync(path.join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  mkdirSync(path.join(repo, "Game"), { recursive: true });
  const link = path.join(makeTempDir("ledger-link-"), "GameLink");
  if (!linkTo(path.join(repo, "Game"), link)) return t.skip("link creation not permitted (EPERM)");
  assert.equal(ledgerRootFor(link), realpathSync.native(repo));
});

test("a link to an unclaimed dir under a harness keeps the link target's own real root", (t) => {
  const repo = makeTempDir("ledger-real-unclaimed-");
  mkdirSync(path.join(repo, ".playdreams"), { recursive: true });
  writeFileSync(path.join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  mkdirSync(path.join(repo, "Other"), { recursive: true });
  const link = path.join(makeTempDir("ledger-link2-"), "OtherLink");
  if (!linkTo(path.join(repo, "Other"), link)) return t.skip("link creation not permitted (EPERM)");
  assert.equal(ledgerRootFor(link), realpathSync.native(path.join(repo, "Other")));
});

test("a project path that does not exist falls back to its lexical root", () => {
  const ghost = path.join(makeTempDir("ledger-ghost-"), "nope");
  assert.equal(ledgerRootFor(ghost), path.resolve(ghost));
});
