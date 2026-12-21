import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  analysedRoot,
  checkCoherence,
  incoherenceDiagnostic,
  installRootOf,
  samePath,
  standDownNote,
} from "./hook-coherence.mjs";

const id = (p) => p;

test("same realpath is coherent regardless of slash direction or a trailing separator", () => {
  const win = checkCoherence({
    hookRoot: "C:/proj/",
    projectRoot: "C:\\proj",
    realpath: id,
    versionOf: () => "1.107.0",
  });
  assert.equal(win.coherent, true);
  const posix = checkCoherence({
    hookRoot: "/a/b/",
    projectRoot: "/a/b",
    realpath: id,
    versionOf: () => "1.107.0",
  });
  assert.equal(posix.coherent, true);
  assert.equal(posix.projectVersion, "1.107.0");
});

test("symlinked/worktree paths that resolve to one root are coherent (realpath, not the literal)", () => {
  const c = checkCoherence({
    hookRoot: "/link/proj",
    projectRoot: "/real/proj",
    realpath: () => "/real/proj",
    versionOf: () => null,
  });
  assert.equal(c.coherent, true, "identical realpath needs no version proof");
});

test("different roots on the SAME harness version are a legitimate copy, not a fault", () => {
  const c = checkCoherence({
    hookRoot: "/old",
    projectRoot: "/new",
    realpath: id,
    versionOf: () => "1.107.0",
  });
  assert.equal(c.coherent, true);
});

test("THE INCIDENT: different roots on different versions is an incoherence, and is reported as one", () => {
  const c = checkCoherence({
    hookRoot: "/old-checkout",
    projectRoot: "/new-worktree",
    realpath: id,
    versionOf: (r) => (r === "/old-checkout" ? "1.97.0" : "1.107.0"),
  });
  assert.equal(c.coherent, false);
  assert.equal(c.hookVersion, "1.97.0");
  assert.equal(c.projectVersion, "1.107.0");
  const d = incoherenceDiagnostic(c, "projection-drift");
  assert.match(d, /INFRASTRUCTURE FAULT/);
  assert.match(d, /NOT EVALUATED/);
  assert.match(d, /\/old-checkout \(harness 1\.97\.0\)/);
  assert.match(d, /\/new-worktree \(harness 1\.107\.0\)/);
  assert.doesNotMatch(d, /out of sync/, "must not be mistakable for a drift block");
});

test("unresolved versions on different roots are NOT proof of identity — the gate stands down", () => {
  const c = checkCoherence({
    hookRoot: "/a",
    projectRoot: "/b",
    realpath: id,
    versionOf: () => null,
  });
  assert.equal(c.coherent, false, "unknown === unknown is exactly the state we must not trust");
  assert.match(incoherenceDiagnostic(c, "x"), /unresolved/);
});

test("samePath is case-sensitive off Windows", () => {
  assert.equal(samePath("/A/b", "/a/b", "linux"), false);
  assert.equal(samePath("C:\\A\\b", "c:/a/B/", "win32"), true);
});

test("analysedRoot prefers the payload cwd, but only when it actually exists", () => {
  const fake = { existsSync: (p) => p === "/exists" };
  assert.equal(analysedRoot({ cwd: "/exists" }, "/fallback", fake), "/exists");
  assert.equal(analysedRoot({ cwd: "/gone" }, "/fallback", fake), "/fallback");
  assert.equal(analysedRoot({}, "/fallback", fake), "/fallback");
  assert.equal(analysedRoot(null, "/fallback", fake), "/fallback");
  assert.equal(analysedRoot({ cwd: 7 }, "/fallback", fake), "/fallback");
});

test("analysedRoot lifts a subfolder cwd to the installation above it (A11)", () => {
  const inst = join("/proj", ".playdreams", "hooks");
  const sub = join("/proj", "resources", "floor_7");
  const fake = { existsSync: (p) => p === inst || p === sub };
  assert.equal(analysedRoot({ cwd: sub }, "/fallback", fake), join("/proj"));
  assert.equal(installRootOf(sub, fake), join("/proj"));
  assert.equal(installRootOf("/elsewhere/x", fake), "/elsewhere/x");
});

test("installRootOf never climbs into a GIT_CEILING_DIRECTORIES ceiling (A20)", () => {
  // The suite runner puts TEMP under <repo>/.tmp/ and sets that ceiling: a fixture project there
  // must stay its own root, not be lifted into the harness checkout around it.
  const inst = join("/repo", ".playdreams", "hooks");
  const fixture = join("/repo", ".tmp", "test-run-1", "proj");
  const fake = { existsSync: (p) => p === inst };
  const env = { GIT_CEILING_DIRECTORIES: join("/repo", ".tmp") };
  assert.equal(installRootOf(fixture, fake, env), fixture);
  assert.equal(installRootOf(join(fixture, "sub"), fake, env), join(fixture, "sub"));
  assert.equal(installRootOf(fixture, fake, {}), join("/repo"));
  // A ceiling elsewhere does not stop an ordinary lift.
  const other = { GIT_CEILING_DIRECTORIES: join("/unrelated") };
  assert.equal(installRootOf(join("/repo", "a", "b"), fake, other), join("/repo"));
});

test("standDownNote names the gate and the unresolved detail", () => {
  const n = standDownNote("[x]", "verify-feature", "f1");
  assert.match(n, /stop_hook_active=true/);
  assert.match(n, /Unresolved: verify-feature \(f1\)/);
  assert.doesNotMatch(standDownNote("[x]", "projection-drift"), /\(\)/);
});
