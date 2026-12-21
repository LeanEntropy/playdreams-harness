// One studio home (plan "worktree-aware gallery" Task 2): with `shared: true` every launch of a
// repository resolves studio-run state to the primary working tree (the default since Task 15);
// with `shared: false` and for a non-git root every path is the launch root's, byte for byte.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { requestsPath } from "../budget-requests.mjs";
import { studioHome } from "../lib/art-project.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  paths,
  SHARED_STUDIO,
  STORE_REL,
  storeRoot,
  studioRunRoot,
} from "../sprite-studio-paths.mjs";
import { captureDirs } from "./capture-store.mjs";
import { acquireHostLock, hostLockKey, hostLockPort } from "./studio-host-lock.mjs";
import { STUDIO_REL, studioPaths } from "./studio-paths.mjs";
import { makeCheckouts } from "./studio-testkit.mjs";

const shared = { shared: true };
// paths() needs the store to exist: create it (in the home) first.
const studioState = (root, opts) => {
  mkdirSync(storeRoot(root, opts), { recursive: true });
  const s = paths(storeRoot(root, opts));
  return {
    paths: studioPaths(root, opts),
    store: s.root,
    ledger: s.ledgerEvents,
    collection: s.imagesIndex,
    jobs: s.jobsDir,
    token: s.sessionToken,
  };
};

test("SHARED_STUDIO is on (Task 15)", () => {
  assert.equal(SHARED_STUDIO, true);
});

test("shared: the primary tree and two worktrees derive one lock key, port, store and ledger", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const homes = [main, wt1, wt2].map((r) => studioRunRoot(r, shared));
  assert.deepEqual(new Set(homes).size, 1);
  assert.equal(homes[0], studioHome(main));
  const keys = homes.map((h) => hostLockKey(h));
  assert.equal(new Set(keys).size, 1);
  assert.equal(new Set(keys.map((k) => hostLockPort(k))).size, 1);
  const [a, b, c] = [main, wt1, wt2].map((r) => studioState(r, shared));
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.equal(a.store, join(homes[0], STORE_REL));
});

test("shared: a launch from a worktree writes nothing under that worktree's .playdreams", async () => {
  const { wt1, wt2 } = makeCheckouts();
  for (const wt of [wt1, wt2]) {
    const home = studioRunRoot(wt, shared);
    const lock = await acquireHostLock(home);
    try {
      assert.equal(lock.held, true);
      assert.ok(hostLockKey(home).startsWith(home), "the lock key lives in the home");
    } finally {
      await lock.release();
    }
    assert.equal(existsSync(join(wt, ".playdreams")), false, `${wt} got a .playdreams`);
    assert.deepEqual(readdirSync(wt).sort(), [".git"]);
  }
});

test("not shared (the intermediate state): every path is the launch root's, one lock per checkout", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const none = makeTempDir("pd-studio-nogit-");
  const off = { shared: false };
  for (const root of [main, wt1, wt2, none]) {
    const st = studioState(root, off);
    assert.equal(st.store, join(root, STORE_REL));
    assert.equal(st.token, join(root, STORE_REL, "session-token"));
    assert.equal(st.ledger, join(root, STORE_REL, "ledger", "events.jsonl"));
    assert.equal(st.paths.dir, join(root, STUDIO_REL));
    assert.equal(st.paths.linkToken, join(root, STORE_REL, "session-token"));
    assert.equal(st.paths.hostFile, join(root, STUDIO_REL, "host.json"));
    assert.equal(st.paths.messages, join(root, STUDIO_REL, "chat", "messages.jsonl"));
    assert.equal(st.paths.linkKeys, join(root, STUDIO_REL, "chat", "link-keys.json"));
    assert.equal(st.paths.inboxIndex, join(root, STUDIO_REL, "chat", "inbox-index.json"));
    assert.equal(studioRunRoot(root, off), root);
  }
  const keys = [main, wt1, wt2, none].map((r) => hostLockKey(studioRunRoot(r, off)));
  assert.equal(new Set(keys).size, 4, "one lock per launch root");
});

test("shared by default: every studio path of a worktree is the primary tree's; non-git is its own", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const none = makeTempDir("pd-studio-nogit-");
  const home = studioHome(main);
  for (const [root, h] of [
    [main, home],
    [wt1, home],
    [wt2, home],
    [none, none],
  ]) {
    assert.equal(studioRunRoot(root), h);
    assert.equal(requestsPath(root), join(h, STORE_REL, "budget-requests.json"));
    assert.equal(captureDirs(root).shots, join(h, ".playdreams/var/screenshots/studio"));
    assert.equal(captureDirs(root).chrome, join(h, ".playdreams/var/tmp/studio-chrome"));
    assert.equal(studioPaths(root).hostFile, join(h, STUDIO_REL, "host.json"));
  }
  assert.equal(
    studioRunRoot(none, shared),
    none,
    "a non-git root is its own home even when shared",
  );
});
