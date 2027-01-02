import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "./feature-contract.mjs";
import { CONTRACT_LOCK, contractRel } from "./lib/feature-contract-store.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = "F-DAILY-STREAK";
const read = (root) => JSON.parse(readFileSync(path.join(root, contractRel(ID)), "utf8"));
const proj = () => {
  const root = makeTempDir("pd-fc-");
  mkdirSync(path.join(root, "docs/features"), { recursive: true });
  return root;
};
const NON_DIRECT = ["--provenance", "restated", "--note", "test fixture"];
const cli = (root, args, stdin = "") =>
  run(args, { cwd: root, readStdin: () => stdin, now: () => "2026-11-01T10:00:00Z" });
const add = (root, quote, extra = []) =>
  cli(
    root,
    [
      "add",
      "--feature",
      ID,
      "--quote",
      "@-",
      "--date",
      "2026-10-01",
      "--source",
      "thread:a",
      // Fixture words are in no archive: record them honestly (direct needs an archive match).
      ...NON_DIRECT,
      ...extra,
    ],
    quote,
  );

test("add is append-only: a second add appends R2, R1 is untouched, same --id refused", () => {
  const root = proj();
  assert.equal(add(root, "The streak resets at midnight.\n").code, 0);
  const r1 = read(root).rules[0];
  assert.equal(
    r1.quote,
    "The streak resets at midnight.",
    "trailing newline from stdin dropped, nothing else",
  );
  assert.equal(add(root, "Weekends never reset it.", ["--source", "thread:b"]).code, 0);
  const c = read(root);
  assert.deepEqual(
    c.rules.map((r) => r.id),
    ["R1", "R2"],
  );
  assert.deepEqual(c.rules[0], r1);
  const dup = add(root, "Something else.", ["--id", "R1", "--source", "thread:c"]);
  assert.equal(dup.code, 1);
  assert.match(dup.err, /rule R1 already exists/);
  assert.equal(read(root).rules.length, 2);
});

test("add refuses an empty quote and a missing source or date", () => {
  const root = proj();
  assert.match(add(root, "  \n").err, /quote is empty/);
  assert.match(
    cli(root, ["add", "--feature", ID, "--quote", "x", "--date", "2026-10-01"]).err,
    /--source/,
  );
  assert.match(cli(root, ["add", "--feature", ID, "--quote", "x", "--source", "s"]).err, /--date/);
  assert.equal(existsSync(path.join(root, contractRel(ID))), false, "a refused add writes nothing");
});

test("every write bumps revision and stamps updatedAt; supersede flips the old clause in one write", () => {
  const root = proj();
  add(root, "Resets at midnight.");
  assert.equal(read(root).revision, 1);
  assert.equal(
    cli(root, ["clause", "--feature", ID, "--rule", "R1", "--expect", "reset at 00:00"]).code,
    0,
  );
  add(root, "Actually reset at 4am.", ["--source", "thread:b"]);
  const r = cli(root, [
    "clause",
    "--feature",
    ID,
    "--rule",
    "R2",
    "--expect",
    "reset at 04:00",
    "--supersedes",
    "R1.1",
  ]);
  assert.equal(r.code, 0, r.err);
  const c = read(root);
  assert.equal(c.revision, 4);
  assert.equal(c.updatedAt, "2026-11-01T10:00:00Z");
  assert.deepEqual(
    c.clauses.map((k) => [k.id, k.status, k.supersededBy ?? null]),
    [
      ["R1.1", "superseded", "R2.1"],
      ["R2.1", "active", null],
    ],
  );
});

test("lock contention: a held contract lock refuses the write (exit 2, unverifiable) and changes nothing", () => {
  const root = proj();
  add(root, "Resets at midnight.");
  const held = acquireLock(path.join(root, CONTRACT_LOCK), { log: () => {} });
  try {
    const r = run(
      [
        "add",
        "--feature",
        ID,
        "--quote",
        "x",
        "--date",
        "2026-10-02",
        "--source",
        "s",
        ...NON_DIRECT,
      ],
      {
        cwd: root,
        lockOpts: { waitMs: 50 },
      },
    );
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /held/);
  } finally {
    releaseLock(held, { log: () => {} });
  }
  assert.equal(read(root).revision, 1);
});

function contractFixture() {
  const root = proj();
  add(root, "Resets at midnight.");
  cli(root, [
    "clause",
    "--feature",
    ID,
    "--rule",
    "R1",
    "--expect",
    "OLD-EXPECT-TEXT reset at 00:00",
  ]);
  add(root, "Reset at 4am, except weekends.", ["--source", "thread:b", "--date", "2026-10-05"]);
  cli(root, [
    "clause",
    "--feature",
    ID,
    "--rule",
    "R2",
    "--expect",
    "reset at 04:00",
    "--supersedes",
    "R1.1",
  ]);
  cli(root, [
    "clause",
    "--feature",
    ID,
    "--rule",
    "R2",
    "--expect",
    "no reset on Sat/Sun",
    "--exception-of",
    "R2.1",
  ]);
  const r = cli(root, [
    "check",
    "--feature",
    ID,
    "--id",
    "streak.reset",
    "--kind",
    "gut",
    "--target",
    "tests/unit/test_streak.gd::test_resets_at_4am",
    "--clauses",
    "R2.1",
    "--bad-revision",
    "abc1234",
  ]);
  assert.equal(r.code, 0, r.err);
  return root;
}

test("render: active + exception clauses with rules verbatim; superseded text never rendered", () => {
  const root = contractFixture();
  const r = cli(root, ["render", ID]);
  assert.equal(r.code, 0, r.err);
  assert.match(
    r.out,
    /FEATURE CONTRACT F-DAILY-STREAK — revision 6 — blob [0-9a-f]{40} \(untracked\)/,
  );
  assert.match(r.out, /- R2\.1 \[active\] reset at 04:00/);
  assert.match(r.out, /- R2\.2 \[exception to R2\.1\] no reset on Sat\/Sun/);
  assert.match(r.out, /> Reset at 4am, except weekends\./);
  assert.match(r.out, /rule R2 \(2026-10-05, source thread:b, restated\)/);
  assert.match(r.out, /Required checks: streak\.reset/);
  assert.match(
    r.out,
    /Superseded clauses: 1 \(not shown\) — full history: .*history F-DAILY-STREAK/,
  );
  assert.doesNotMatch(r.out, /OLD-EXPECT-TEXT/);
  const c = read(root);
  assert.deepEqual(c.checks[0].regression, { badRevision: "abc1234", provenFailing: null });
  assert.deepEqual(c.clauses.find((k) => k.id === "R2.1").checks, ["streak.reset"]);
  assert.match(cli(root, ["history", ID]).out, /OLD-EXPECT-TEXT/, "history keeps superseded text");
});

test("render over budget exits 1 with the size and the CLAUSES: hint, never truncating", () => {
  const root = contractFixture();
  const full = cli(root, ["render", ID]).out;
  const r = cli(root, ["render", ID, "--budget", "100"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, new RegExp(`${full.length} chars exceeds the budget of 100`));
  assert.match(r.err, /CLAUSES: <ids>/);
  const narrow = cli(root, ["render", ID, "--clauses", "R2.2"]);
  assert.equal(narrow.code, 0);
  assert.doesNotMatch(narrow.out, /- R2\.1 /);
  assert.match(cli(root, ["render", ID, "--clauses", "R1.1"]).err, /superseded by R2\.1/);
});

test("run from a linked worktree, the write lands in the MAIN checkout", () => {
  const main = makeTempDir("pd-fc-main-");
  const git = (cwd, ...a) =>
    execFileSync("git", a, { windowsHide: true, cwd, env: spawnEnvForTests(), stdio: "pipe" });
  git(main, "init", "-q");
  git(
    main,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  const wt = path.join(main, ".worktrees", "w1");
  git(main, "worktree", "add", "-q", wt);
  execFileSync(
    process.execPath,
    [
      path.join(HERE, "feature-contract.mjs"),
      "add",
      "--feature",
      ID,
      "--quote",
      "@-",
      "--date",
      "2026-10-01",
      "--source",
      "s",
      ...NON_DIRECT,
    ],
    {
      windowsHide: true,
      cwd: wt,
      input: "From the worktree.",
      env: spawnEnvForTests(),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  assert.equal(read(main).rules[0].quote, "From the worktree.");
  assert.equal(
    existsSync(path.join(wt, contractRel(ID))),
    false,
    "nothing written to the worktree copy",
  );
});

test("a malformed contract on disk is refused, not overwritten", () => {
  const root = proj();
  writeFileSync(path.join(root, contractRel(ID)), "{ not json");
  const r = add(root, "x");
  assert.equal(r.code, 1);
  assert.match(r.err, /not valid JSON/);
  assert.equal(readFileSync(path.join(root, contractRel(ID)), "utf8"), "{ not json");
});

test("--quote @<file> is refused: only @- (stdin) or inline text, never a file read", () => {
  const root = proj();
  const secret = path.join(root, "secret.txt");
  writeFileSync(secret, "TOP-SECRET-VALUE");
  const r = cli(root, [
    "add",
    "--feature",
    ID,
    "--quote",
    `@${secret}`,
    "--date",
    "2026-10-01",
    "--source",
    "s",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /only @- \(stdin\) or inline text is accepted, never @<file>/);
  assert.equal(existsSync(path.join(root, contractRel(ID))), false, "nothing written");
  assert.equal(add(root, "Inline still works.").code, 0);
});
