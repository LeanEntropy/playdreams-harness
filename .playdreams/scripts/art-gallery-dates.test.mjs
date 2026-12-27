// G8: dates that mean something (plan 2026-11-20 §6.8). Pure rules (changedAtOf, dayBounds, quick
// ranges), the git index reader (real git), and the gallery list/facets over real commits.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { clearGitMemo } from "./art-checkout-git.mjs";
import { changedAtOf, dayBounds, readGitIndex, versionDate } from "./art-gallery-dates.mjs";
import { createGitJobs } from "./art-index-jobs.mjs";
import { refreshIndex, setIndexJobs } from "./art-index-refresh.mjs";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { call, gitScene, png, settleIndex } from "./lib/art-gallery-testkit.mjs";
import { execFile, execFileSync } from "./lib/env-child.mjs";
import { PORT, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { quickRange } from "./sprite-studio-assets/gallery-view.js";

const H = 3_600_000;
const DAY = 24 * H;
const NY = "America/New_York";

test("dayBounds: local midnights in the zone, `to` exclusive at the next local midnight", () => {
  const b = dayBounds("2026-11-20", "2026-11-20", NY);
  assert.equal(b.from, Date.parse("2026-11-20T05:00:00Z"));
  assert.equal(b.to, Date.parse("2026-11-21T05:00:00Z"));
  const lateLocal = Date.parse("2026-11-21T04:30:00Z"); // 23:30 in New York, the next UTC day
  assert.ok(lateLocal >= b.from && lateLocal < b.to, "23:30 local is still the local day");
  const spring = dayBounds("2026-03-08", "2026-03-08", NY);
  assert.equal(spring.to - spring.from, 23 * H, "a DST-change day is the whole local day");
  const fall = dayBounds("2026-11-01", "2026-11-01", NY);
  assert.equal(fall.to - fall.from, 25 * H);
  const open = dayBounds("2026-11-20", "", NY);
  assert.equal(open.to, null);
  assert.equal(dayBounds("", "", NY).from, null);
});

test("dayBounds: a bare date with no zone is host-local, and agrees with the host's own zone", () => {
  const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const bare = dayBounds("2026-11-20", "2026-11-20");
  assert.equal(bare.from, new Date(2026, 10, 20).getTime());
  assert.equal(bare.to, new Date(2026, 10, 21).getTime());
  assert.deepEqual(dayBounds("2026-11-20", "2026-11-20", host), bare);
  assert.deepEqual(dayBounds("2026-11-20", "2026-11-20", "Not/AZone"), bare, "bad zone: host");
});

test("changedAtOf: recorded for these bytes, else committed, else file time; first-seen never", () => {
  const MON = Date.parse("2026-11-16T09:00:00Z");
  const FRI = Date.parse("2026-11-20T15:00:00Z");
  const mine = { at: MON, sha256: "b".repeat(64) };
  assert.deepEqual(changedAtOf({ sha256: "b".repeat(64), recorded: mine, fileMs: FRI }), {
    changedAt: MON,
    dateBasis: "recorded",
  });
  // A created event for EARLIER bytes of the path is never the date of the edited bytes.
  const old = { at: MON, sha256: "a".repeat(64) };
  const edited = { sha256: "b".repeat(64), recorded: old, committedAt: null, fileMs: FRI };
  assert.deepEqual(changedAtOf(edited), { changedAt: FRI, dateBasis: "file" }, "uncommitted");
  assert.deepEqual(changedAtOf({ ...edited, committedAt: FRI, fileMs: FRI + DAY }), {
    changedAt: FRI,
    dateBasis: "committed",
  });
  assert.deepEqual(changedAtOf({ sha256: "c".repeat(64) }), { changedAt: null, dateBasis: null });
});

test("versionDate: a branch-only version is dated by the latest branch commit touching it", () => {
  const touched = Date.parse("2026-11-18T10:00:00Z");
  const v = { branchOnly: true, sha256: null, changedAt: touched, oldestMtimeMs: touched };
  assert.deepEqual(versionDate(null, "art/x.png", v), {
    changedAt: touched,
    dateBasis: "committed",
  });
  const work = { sha256: "d".repeat(64), oldestMtimeMs: touched + H };
  assert.deepEqual(versionDate(null, "art/x.png", work), {
    changedAt: touched + H,
    dateBasis: "file",
  });
});

test("quick ranges: Today, Yesterday, This week (Monday start), Clear, for a fixed clock", () => {
  const sun = new Date(2026, 10, 22, 12, 0);
  assert.deepEqual(quickRange("today", sun), { from: "2026-11-22", to: "2026-11-22" });
  assert.deepEqual(quickRange("yesterday", sun), { from: "2026-11-21", to: "2026-11-21" });
  assert.deepEqual(quickRange("week", sun), { from: "2026-11-16", to: "2026-11-22" });
  const mon = new Date(2026, 10, 23, 0, 5);
  assert.deepEqual(quickRange("week", mon), { from: "2026-11-23", to: "2026-11-23" });
  assert.deepEqual(quickRange("yesterday", new Date(2026, 2, 1, 8)), {
    from: "2026-02-28",
    to: "2026-02-28",
  });
  assert.deepEqual(quickRange("clear", sun), { from: "", to: "" });
});

// ---- real git ----
const env = spawnEnvForTests();
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore", env });
} catch {
  hasGit = false;
}
const bases = [];
after(() => {
  for (const b of bases) rmSync(b, { recursive: true, force: true });
});
const g = (cwd, args, extra = {}) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...env, ...extra },
  }).trim();
const runGit = (args, { cwd, input, signal } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      { cwd, env, signal, encoding: "utf8", maxBuffer: 64 << 20 },
      (e, out) => (e ? reject(e) : resolve(out)),
    );
    child.stdin.on("error", () => {}); // EPIPE: a git that exits without reading its input
    child.stdin.end(input ?? "");
  });
const put = (root, rel, buf) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
};
function repo(prefix) {
  const base = makeTempDir(prefix);
  bases.push(base);
  const root = join(base, "main");
  mkdirSync(root);
  g(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ])
    g(root, ["config", k, v]);
  put(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  return realpathSync.native(root);
}
const at = (ms) => {
  const s = `${Math.floor(ms / 1000)} +0000`;
  return { GIT_COMMITTER_DATE: s, GIT_AUTHOR_DATE: s };
};
const ymd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("readGitIndex: v2 and v4 entries give each path's blob id and stat", { skip: !hasGit }, () => {
  const root = repo("g8-index-");
  put(root, "Game/a.png", png(1));
  put(root, "Game/deep/dir/b.png", png(2));
  g(root, ["add", "-A"]);
  const want = g(root, ["ls-files", "-s", "Game/deep/dir/b.png"]).split(/\s+/)[1];
  const v2 = readGitIndex(join(root, ".git"));
  assert.equal(v2.get(pathKey("Game/deep/dir/b.png")).oid, want);
  assert.equal(v2.get(pathKey("Game/a.png")).size, png(1).length);
  g(root, ["update-index", "--index-version", "4"]);
  const v4 = readGitIndex(join(root, ".git"));
  assert.equal(v4.get(pathKey("Game/deep/dir/b.png")).oid, want);
  assert.equal(v4.size, v2.size);
});

test("gallery dates: committed-before-today files are not Today; new, edited and recorded are", {
  skip: !hasGit,
}, async () => {
  clearGitMemo();
  const root = repo("g8-api-");
  const old = Date.now() - 3 * DAY;
  put(root, "Game/a.png", png(1));
  put(root, "Game/b.png", png(2));
  // Written moments before the edit below: the git index compares size and whole seconds, so a
  // same-size edit within one second of the commit would read as committed.
  const wrote = new Date(Date.now() - 5000);
  for (const f of ["Game/a.png", "Game/b.png"]) utimesSync(join(root, f), wrote, wrote);
  g(root, ["add", "-A"]);
  g(root, ["commit", "-q", "-m", "c1"], at(old));
  refreshArt(root, { budgetMs: 20000 }); // every file is first SEEN today
  const jobs = createGitJobs({ runGit, timeoutMs: 10_000 });
  setIndexJobs(jobs);
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      const r = refreshIndex(root, { jobs, budgetMs: 5000 });
      await jobs.idle();
      if (r.complete) break;
    }
  };
  await settle();
  const ctx = { repoRoot: root, port: PORT, token: TOKEN };
  const today = ymd(new Date());
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = `from=${today}&to=${today}&tz=${encodeURIComponent(tz)}`;
  const list = async () => (await call(ctx, "GET", `gallery?versions=1&${q}`)).json;
  const facets = async () => (await call(ctx, "GET", `gallery/facets?${q}`)).json.facets;
  assert.equal((await list()).total, 0, "committed three days ago, observed today: not Today");
  assert.deepEqual((await facets()).category, {
    all: 0,
    game: 0,
    marketing: 0,
    progress: 0,
    starred: 0,
    nosource: 0,
    agent: 0,
    screenshots: 0, // the Screenshots chip (owner request 2026-12-16)
  });
  assert.deepEqual((await facets()).kind, {});

  put(root, "Game/c.png", png(3)); // untracked, written today
  put(root, "Game/b.png", png(9)); // an uncommitted edit today
  refreshArt(root, { budgetMs: 20000 });
  put(root, "Game/d.png", png(4)); // made by a tool that records it
  recordArt(root, { files: [join(root, "Game/d.png")], origin: "generated" });
  await settle();
  const got = await list();
  assert.deepEqual(got.items.map((i) => i.path).sort(), ["Game/b.png", "Game/c.png", "Game/d.png"]);
  const basis = Object.fromEntries(got.items.map((i) => [i.path, i.dateBasis]));
  assert.deepEqual(basis, { "Game/b.png": "file", "Game/c.png": "file", "Game/d.png": "recorded" });
  const f = await facets();
  assert.equal(f.category.all, got.total, "facet counts equal the list total");
  assert.equal(f.kind.image, got.total);

  const all = (await call(ctx, "GET", "gallery?versions=1&sort=newest")).json.items;
  assert.equal(all.at(-1).path, "Game/a.png", "newest first by changedAt: the old commit last");
  assert.equal(all.at(-1).dateBasis, "committed");
  assert.equal(all.at(-1).changedAt, Math.floor(old / 1000) * 1000);
  const oldDay = ymd(new Date(old));
  const thatDay = (
    await call(
      ctx,
      "GET",
      `gallery?versions=1&from=${oldDay}&to=${oldDay}&tz=${encodeURIComponent(tz)}`,
    )
  ).json;
  assert.deepEqual(
    thatDay.items.map((i) => i.path),
    ["Game/a.png"],
  );
});

test("worktree-only items obey the same date filter", async () => {
  const s = await gitScene(
    "g8-wt-",
    { "art/hero.png": png(1, 4, 4) },
    { w1: { "art/new.png": png(5, 3, 3) } },
  );
  const longAgo = (Date.now() - 10 * DAY) / 1000;
  utimesSync(join(s.roots.w1, "art/new.png"), longAgo, longAgo);
  await settleIndex(s.home, s.jobs);
  const ctx = s.ctxFor(s.home);
  const day = (ms) => ymd(new Date(ms));
  const q = (d) => `gallery?versions=1&from=${d}&to=${d}`;
  const then = (await call(ctx, "GET", q(day(longAgo * 1000)))).json;
  assert.ok(
    then.items.some((i) => i.path === "art/new.png"),
    "dated by its file time",
  );
  const now = (await call(ctx, "GET", q(day(Date.now())))).json;
  assert.equal(
    now.items.some((i) => i.path === "art/new.png"),
    false,
  );
});
