import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { run } from "./feature-events.mjs";
import { appendEvents, EVENTS_REL, readEvents, verifyChain } from "./lib/feature-events-store.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STORE = pathToFileURL(path.join(HERE, "lib", "feature-events-store.mjs")).href;
const cli = (root, args, stdin = "") => run(args, { cwd: root, readStdin: () => stdin });
const fb = (root, text, extra = []) =>
  cli(
    root,
    [
      "append",
      "--kind",
      "feedback",
      "--feature",
      "F-A",
      "--source",
      "chat:1",
      "--author",
      "owner",
      "--text",
      "@-",
      ...extra,
    ],
    text,
  );

test("concurrent appends from two processes: no lost row, gap-free monotonic seq, chain intact", async () => {
  const root = makeTempDir("pd-ev-");
  const scripts = makeTempDir("pd-ev-drv-");
  const driver = path.join(scripts, "drive.mjs");
  writeFileSync(
    driver,
    `import { appendEvents } from ${JSON.stringify(STORE)};
const [root, who] = process.argv.slice(2);
for (let i = 0; i < 40; i++)
  appendEvents(root, [{ kind: "feedback", feature: "F-A", source: who + ":" + i, text: "t" }], { lockOpts: { waitMs: 20000 } });
`,
  );
  const go = (who) =>
    new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [driver, root, who], {
        windowsHide: true,
        env: spawnEnvForTests(),
        stdio: "pipe",
      });
      let err = "";
      p.stderr.on("data", (d) => {
        err += d;
      });
      p.on("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`${who} exit ${code}: ${err}`)),
      );
    });
  await Promise.all([go("a"), go("b")]);
  const rows = readEvents(root);
  assert.equal(rows.length, 80);
  assert.deepEqual(
    rows.map((r) => r.seq),
    Array.from({ length: 80 }, (_, i) => i + 1),
  );
  assert.equal(new Set(rows.map((r) => r.source)).size, 80, "every row survived");
  assert.deepEqual(verifyChain(root), { ok: true, count: 80 });
});

test("an append from a linked worktree lands in the MAIN checkout's store", () => {
  const main = makeTempDir("pd-ev-main-");
  const gitdir = path.join(main, ".git", "worktrees", "wt");
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(path.join(gitdir, "commondir"), "../..\n");
  const wt = path.join(main, ".worktrees", "wt");
  mkdirSync(wt, { recursive: true });
  writeFileSync(path.join(wt, ".git"), `gitdir: ${gitdir}\n`);
  const r = fb(wt, "From the worktree.");
  assert.equal(r.code, 0, r.err);
  assert.equal(readEvents(main)[0].text, "From the worktree.");
  assert.equal(existsSync(path.join(wt, EVENTS_REL)), false, "nothing in the worktree copy");
  assert.match(cli(wt, ["list", "--kind", "feedback"]).out, /From the worktree\./);
});

test("verify-chain: intact passes; a hand edit or a deleted row is reported (exit 1)", () => {
  const root = makeTempDir("pd-ev-");
  assert.equal(cli(root, ["verify-chain"]).code, 3, "no store yet is absent, not a pass");
  for (const t of ["one", "two", "three"]) assert.equal(fb(root, t).code, 0);
  assert.equal(cli(root, ["verify-chain"]).code, 0);
  const p = path.join(root, EVENTS_REL);
  const lines = readFileSync(p, "utf8").split("\n");
  writeFileSync(p, lines.join("\n").replace('"text":"two"', '"text":"TWO"'));
  const edited = cli(root, ["verify-chain"]);
  assert.equal(edited.code, 1);
  assert.match(edited.err, /line 3 \(seq 3\): prevSha256/);
  writeFileSync(p, [lines[0], lines[2], ""].join("\n"));
  assert.match(cli(root, ["verify-chain"]).err, /line 2 \(seq 3\): seq 3 != 2/);
});

test("feedback via the CLI fallback is deduped; list filters by feature and kind", () => {
  const root = makeTempDir("pd-ev-");
  assert.match(fb(root, "Brighter, please.\n").out, /appended seq 1 feedback F-A/);
  assert.match(fb(root, "Brighter, please.").out, /already archived/);
  appendEvents(root, [{ kind: "rule-added", feature: "F-B", rule: "R1" }]);
  assert.equal(JSON.parse(cli(root, ["list", "--feature", "F-A", "--json"]).out).length, 1);
  assert.equal(
    JSON.parse(cli(root, ["list", "--kind", "rule-added", "--json"]).out)[0].feature,
    "F-B",
  );
  assert.match(fb(root, "x", ["--text", "@secret.txt"]).err, /unknown flag|only @- \(stdin\)/);
});

test("append refuses every kind another CLI owns (approvals, proposals, acceptances) and unknown flags", () => {
  const root = makeTempDir("pd-ev-");
  appendEvents(root, [
    {
      kind: "feedback",
      feature: "F-A",
      source: "h",
      access: "owner",
      text: "approve F-A/candidate-1",
    },
  ]);
  for (const k of [
    "rule-added",
    "reference-proposed",
    "reference-approved",
    "asset-approved",
    "accepted-for-release",
    "acceptance-withdrawn",
    "feedback-dismissed",
  ]) {
    const r = cli(root, [
      "append",
      "--kind",
      k,
      "--feature",
      "F-A",
      "--reference",
      "ref-1",
      "--source",
      "1",
    ]);
    assert.equal(r.code, 1, k);
    assert.match(r.err, /is refused: append writes feedback only/, k);
  }
  assert.equal(readEvents(root).length, 1, "nothing was written");
  assert.match(
    cli(root, ["append", "--kind", "feedback", "--at", "2020-01-01"]).err,
    /unknown flag --at/,
  );
});

test("register-page maps an artifact URL (query ignored) to a feature", () => {
  const root = makeTempDir("pd-ev-");
  const r = cli(root, [
    "register-page",
    "--feature",
    "F-A",
    "--url",
    "https://claude.ai/artifact/Xy9?x=1",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /artifact:Xy9 -> F-A/);
  assert.match(
    cli(root, ["register-page", "--feature", "bad id!", "--url", "u"]).err,
    /feature id/,
  );
});
