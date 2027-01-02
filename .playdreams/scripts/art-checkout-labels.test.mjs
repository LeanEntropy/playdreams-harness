// @policy-exempt: unit test of art-checkout-labels (injected runGit + fsLike)
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutLabel } from "./art-checkout-labels.mjs";

const HOME = join("x", "home");
const LOG = join(HOME, ".playdreams", "var", "tracking", "model-runs.jsonl");

function memFs(files) {
  return {
    statSync(p) {
      if (!(p in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { size: files[p].length, mtimeMs: 1 };
    },
    readFileSync(p) {
      if (!(p in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return files[p];
    },
  };
}

const row = (o) =>
  JSON.stringify({ role: "dispatch:general-purpose", outcome: "unreviewed", ...o });
const logFs = (...rows) => memFs({ [LOG]: `${rows.join("\n")}\n` });

const agentCheckout = (id, extra = {}) => ({
  id: "w-0123456789ab",
  root: join("x", "home", ".claude", "worktrees", `agent-${id}`),
  adminName: `agent-${id}`,
  head: "h1",
  branch: `worktree-agent-${id}`,
  detached: false,
  locked: true,
  primary: false,
  ...extra,
});

const gitSaying =
  (subject, calls = []) =>
  (args, opts) => {
    calls.push({ args, opts });
    return Buffer.from(subject ? `${subject}\n` : "");
  };

test("primary working tree is always Main project", () => {
  const calls = [];
  const out = checkoutLabel(
    HOME,
    { id: "w-main", root: HOME, adminName: null, head: "h0", branch: "main", primary: true },
    { runGit: gitSaying("feat: x", calls), base: "b0", fsLike: logFs(row({ task: "t" })) },
  );
  assert.deepEqual(out, { label: "Main project", source: null });
  assert.equal(calls.length, 0);
});

test("task: newest dispatch description of the owning agent wins over commit", () => {
  const fsLike = logFs(
    row({ task: "Old description", agentId: "a1b2c3" }),
    row({ task: "Other agent", agentId: "zzz999" }),
    "not json",
    row({ task: "Gallery plan Task 6: checkout labels", agentId: "a1b2c3" }),
  );
  const out = checkoutLabel(HOME, agentCheckout("a1b2c3"), {
    runGit: gitSaying("feat: commit subject"),
    base: "b0",
    fsLike,
  });
  assert.deepEqual(out, { label: "Gallery plan Task 6: checkout labels", source: "task" });
});

test("commit: newest own commit subject when no task is known", () => {
  const calls = [];
  const out = checkoutLabel(HOME, agentCheckout("nolog1"), {
    runGit: gitSaying("feat(art): add hero idle", calls),
    base: "b0",
    fsLike: logFs(row({ task: "unrelated", agentId: "other1" })),
  });
  assert.deepEqual(out, { label: "feat(art): add hero idle", source: "commit" });
  assert.deepEqual(calls[0].args, ["log", "-1", "--format=%s", "b0..h1"]);
  assert.equal(calls[0].opts.cwd, agentCheckout("nolog1").root);
});

test("commit range falls back to the canonical head when no base is given", () => {
  const calls = [];
  checkoutLabel(HOME, agentCheckout("nolog2", { head: "h2" }), {
    runGit: gitSaying("fix: y", calls),
    canonicalHead: "c9",
    fsLike: memFs({}),
  });
  assert.deepEqual(calls[0].args, ["log", "-1", "--format=%s", "c9..h2"]);
});

test("commit subjects are cached by range", () => {
  const calls = [];
  const opts = { runGit: gitSaying("feat: once", calls), base: "bc", fsLike: memFs({}) };
  const c = agentCheckout("cache1", { head: "hc" });
  checkoutLabel(HOME, c, opts);
  checkoutLabel(HOME, c, opts);
  assert.equal(calls.length, 1);
});

test("null when neither task nor commit exists (no own commits, git failure, no log)", () => {
  const none = { label: null, source: null };
  assert.deepEqual(
    checkoutLabel(HOME, agentCheckout("n1", { head: "hn1" }), {
      runGit: gitSaying(""),
      base: "b0",
      fsLike: memFs({}),
    }),
    none,
  );
  const throwing = () => {
    throw new Error("git died");
  };
  assert.deepEqual(
    checkoutLabel(HOME, agentCheckout("n2", { head: "hn2" }), {
      runGit: throwing,
      base: "b0",
      fsLike: memFs({}),
    }),
    none,
  );
  assert.deepEqual(checkoutLabel(HOME, agentCheckout("n3"), { fsLike: memFs({}) }), none);
});

test("no label is ever a branch or folder name", () => {
  const c = {
    id: "w-aaaaaaaaaaaa",
    root: join("x", "wt", "feature-hero"),
    adminName: "feature-hero",
    head: "hb",
    branch: "feature/hero",
    primary: false,
  };
  for (const subject of ["feature/hero", "feature-hero", "refs/heads/feature/hero", "FEATURE-HERO"])
    assert.deepEqual(
      checkoutLabel(
        HOME,
        { ...c, head: `h-${subject}` },
        {
          runGit: gitSaying(subject),
          base: "b0",
          fsLike: memFs({}),
        },
      ),
      { label: null, source: null },
      subject,
    );
  // a task description equal to the agent worktree's branch or folder is dropped too
  const a = agentCheckout("abc123", { head: "hx" });
  const out = checkoutLabel(HOME, a, {
    runGit: gitSaying("feat: real work"),
    base: "b0",
    fsLike: logFs(row({ task: a.branch, agentId: "abc123" })),
  });
  assert.deepEqual(out, { label: "feat: real work", source: "commit" });
});

test("a non-agent admin name never looks up a task", () => {
  const out = checkoutLabel(
    HOME,
    { ...agentCheckout("x"), adminName: "my-feature", head: "hm" },
    {
      runGit: gitSaying(""),
      base: "b0",
      fsLike: logFs(row({ task: "should not match", agentId: "my-feature" })),
    },
  );
  assert.deepEqual(out, { label: null, source: null });
});
