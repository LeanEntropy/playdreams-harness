// playable-worktree.test — THE DIRECTOR ALWAYS HAS A RUNNING VERSION, proved against real git.
//
// REAL REPOSITORIES, NOT A MOCKED `git`. Every question this module answers — is that path a
// worktree, is this commit an ancestor, is the checkout dirty — is a question about git's actual
// behaviour, and a fake `git` would only ever confirm what the author already believed. So the
// fixtures below are `git init`ed repositories with real worktrees, and the one thing that IS a
// frozen file is the corpus of verification records, because that is the input a later edit could
// quietly widen.
//
// FIRING FIRST, THEN PASSING. `advance` is the load-bearing check, and it is demonstrated refusing
// ten distinct shapes of bad evidence on a real commit before it is shown allowing the two good
// shapes on the same commit. The four refusals that matter most each get their own end-to-end test
// against a real worktree as well, because a corpus proves the predicate and only a real `advance`
// proves the checkout did not move.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, repoRoot } from "./paths.mjs";
import {
  adoptPlayable,
  advancePlayable,
  createPlayable,
  listWorktrees,
  PLAYABLE_STATE,
  PLAYABLE_STATES,
  playableStatus,
  REQUIRED_SECTIONS,
  readState,
  verificationFor,
} from "./playable-worktree.mjs";
import { EXIT } from "./verdict.mjs";

const ROOT = repoRoot(import.meta.url);
const CORPUS = JSON.parse(
  readFileSync(
    join(ROOT, ".playdreams/scripts/__fixtures__/playable-worktree/verify-records.json"),
    "utf8",
  ),
);

const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** A real repository with one commit, and a harness state dir. */
function repo() {
  const root = makeTempDir("pw-");
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  g(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "one\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "one");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  return root;
}
const commit = (root, body) => {
  writeFileSync(join(root, "a.txt"), body);
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", body.trim());
  return g(root, "rev-parse", "HEAD");
};
/** Write a verification record dated relative to the CURRENT HEAD's committer time. */
const recordFor = (root, { offsetMs = 60_000, smoke = true, tests = true } = {}) => {
  const at = new Date(
    Date.parse(g(root, "show", "-s", "--format=%cI", "HEAD")) + offsetMs,
  ).toISOString();
  writeFileSync(
    join(root, FEATURE_VERIFY),
    JSON.stringify({ smoke: { ok: smoke, ranAt: at }, tests: { ok: tests, ranAt: at } }),
  );
};

// ── the frozen evidence corpus: every bad shape refused, the good one allowed ─

test("FIRING then PASSING: every frozen verification record reaches its own `_expect`", () => {
  const root = repo();
  for (const c of CORPUS.cases) {
    const v = verificationFor(root, {
      sha: "deadbeefcafe",
      commitIso: CORPUS.commitIso,
      record: c.record,
    });
    assert.equal(
      v.ok,
      c._expect === "allow",
      `"${c.id}" must ${c._expect} — ${c._why}\n  got ok=${v.ok}: ${v.why}`,
    );
    if (!v.ok)
      assert.equal(v.evidence, null, `"${c.id}" was refused and must carry NO evidence object`);
    else assert.ok(v.evidence.smoke.ok && v.evidence.tests.ok);
  }
  assert.ok(
    CORPUS.cases.filter((c) => c._expect === "refuse").length >= 8,
    "the corpus must keep refusing at least eight distinct bad shapes — thinning it is how this check would go quiet",
  );
});

test("a capture is recorded when present and never required", () => {
  const root = repo();
  const withCap = CORPUS.cases.find((c) => c.id === "fresh-and-green");
  const without = CORPUS.cases.find((c) => c.id === "fresh-and-green-no-capture");
  assert.equal(
    verificationFor(root, { sha: "x", commitIso: CORPUS.commitIso, record: withCap.record })
      .evidence.capture,
    "C:/tmp/shot.png",
  );
  assert.equal(
    verificationFor(root, { sha: "x", commitIso: CORPUS.commitIso, record: without.record })
      .evidence.capture,
    null,
  );
});

test("the sections this rests on are the ones the harness's own record writer writes", () => {
  // `feature-verify-record.mjs` is the SOLE writer of feature-verify.json and declares its sections
  // there. If that list ever loses `smoke` or `tests`, this module is reading a field nobody writes
  // and would refuse every advance forever — a failure that must surface here, not in the field.
  const src = readFileSync(join(ROOT, ".playdreams/scripts/feature-verify-record.mjs"), "utf8");
  for (const s of REQUIRED_SECTIONS)
    assert.match(
      src,
      new RegExp(`SECTIONS\\s*=\\s*\\[[^\\]]*"${s}"`),
      `feature-verify-record.mjs no longer declares a "${s}" section`,
    );
  assert.match(
    src,
    /ranAt: now\(\)\.toISOString\(\)/,
    "sections must still be stamped with `ranAt`",
  );
});

// ── status ───────────────────────────────────────────────────────────────────

test("no playable checkout is `none` and NOT ok — the absence is the report", () => {
  const s = playableStatus({ root: repo() });
  assert.equal(s.state, "none");
  assert.equal(s.ok, false, "a director with no running copy is the problem, not the baseline");
  assert.match(s.why, /no guaranteed-running copy/);
  // UNVERIFIABLE, never pass: there is no registered subject in front of the instrument. A `[V]`
  // here would be the vacuous pass the verdict contract exists to refuse.
  assert.equal(s.verdict.status, "unverifiable");
  assert.equal(s.verdict.checked, 0);
});

test("git unavailable is `unknown`, never healthy", () => {
  const notARepo = makeTempDir("pw-norepo-");
  const s = playableStatus({ root: notARepo });
  assert.equal(s.state, "unknown");
  assert.equal(s.ok, false);
  assert.equal(s.verdict.status, "unverifiable");
  assert.match(s.why, /UNKNOWN, which is not the same as fine/);
});

test("an AGENT's isolation worktree is never mistaken for the playable checkout", () => {
  const root = repo();
  const agentWt = join(root, ".claude/worktrees/agent-abc123");
  mkdirSync(join(root, ".claude/worktrees"), { recursive: true });
  g(root, "worktree", "add", "--detach", "-q", agentWt, "HEAD");

  const wts = listWorktrees(root);
  assert.equal(
    wts.worktrees.length,
    0,
    "a dispatched agent's worktree is the thing a playable checkout exists to be safe FROM; discovering it as one would pin the director to a tree an agent is mid-edit in",
  );
  assert.equal(playableStatus({ root }).state, "none");
});

test("an unregistered detached worktree is discovered and offered for adoption", () => {
  const root = repo();
  const play = `${root}-play`;
  g(root, "worktree", "add", "--detach", "-q", play, "HEAD");
  const s = playableStatus({ root });
  assert.equal(s.state, "unregistered");
  assert.equal(
    s.ok,
    false,
    "a checkout nobody recorded cannot be kept current, so it is not yet a solution",
  );
  assert.equal(s.verdict.status, "unverifiable");
  assert.match(s.why, /adopt --path/);
  rmSync(play, { recursive: true, force: true });
});

// ── create / behind / diverged / broken ─────────────────────────────────────

test("create makes a DETACHED checkout, registers it, and status reads `current`", () => {
  const root = repo();
  const play = `${root}-play`;
  const r = createPlayable({ root, path: play });
  assert.equal(r.ok, true, r.why);
  assert.equal(g(play, "rev-parse", "HEAD"), g(root, "rev-parse", "HEAD"));
  assert.equal(
    g(play, "rev-parse", "--abbrev-ref", "HEAD"),
    "HEAD",
    "the playable checkout must be DETACHED — a branch here drifts, gets committed onto, and turns the director's read-only copy into a second place work happens",
  );

  const s = playableStatus({ root });
  assert.equal(s.state, "current");
  assert.equal(s.ok, true);
  assert.equal(s.verdict.status, "pass");
  assert.equal(s.verdict.of, 1, "a pass must carry its denominator");
  assert.equal(readState(root).commit, g(root, "rev-parse", "HEAD"));
  assert.ok(existsSync(join(root, PLAYABLE_STATE)));
  rmSync(play, { recursive: true, force: true });
});

test("`behind` is a healthy state with a real count — being pinned is the point", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  commit(root, "two\n");
  commit(root, "three\n");
  const s = playableStatus({ root });
  assert.equal(s.state, "behind");
  assert.equal(s.behind, 2);
  assert.equal(s.ok, true, "a pinned checkout falling behind is the DESIGN, not a fault");
  assert.equal(s.verdict.status, "pass");
  rmSync(play, { recursive: true, force: true });
});

test("`diverged` fires when the pinned commit leaves HEAD's history — not reported as `behind`", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  // A history with no relation to the pinned commit — what a force-push or a rebase leaves behind.
  g(root, "checkout", "-q", "--orphan", "rewritten");
  writeFileSync(join(root, "a.txt"), "elsewhere\n");
  g(root, "add", "a.txt");
  g(root, "commit", "-q", "-m", "rewritten");
  const s = playableStatus({ root });
  assert.equal(s.state, "diverged");
  assert.equal(s.ok, false, "a stranded checkout is not a running copy of THIS line of work");
  assert.equal(s.verdict.status, "fail");
  rmSync(play, { recursive: true, force: true });
});

test("a registered path that is gone is `broken`, not silently `none`", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  rmSync(play, { recursive: true, force: true });
  const s = playableStatus({ root });
  assert.equal(s.state, "broken");
  assert.equal(s.ok, false);
  assert.equal(s.verdict.status, "fail");
  assert.match(s.why, /gone and nothing said so/);
});

// ── advance: the fail-closed half ───────────────────────────────────────────

test("FIRES: advance REFUSES with no verification record", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  const r = advancePlayable({ root });
  assert.equal(r.ok, false);
  assert.equal(r.blocked, true);
  assert.match(r.why, /REFUSED/);
  assert.equal(r.verdict.status, "fail");
  assert.equal(
    g(play, "rev-parse", "HEAD") === target,
    false,
    "the playable checkout must NOT have moved",
  );
  rmSync(play, { recursive: true, force: true });
});

test("FIRES: advance REFUSES a record that ran BEFORE the commit", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  // GREEN, but an hour older than the commit it claims to vouch for. This is the case the whole
  // freshness comparison exists for: "there is a green record somewhere" is not "this commit runs".
  recordFor(root, { offsetMs: -3_600_000 });
  const r = advancePlayable({ root });
  assert.equal(r.ok, false);
  assert.equal(r.verdict.status, "fail");
  assert.match(r.why, /BEFORE .* was committed/);
  assert.notEqual(
    g(play, "rev-parse", "HEAD"),
    target,
    "a stale-but-green record must not move the checkout",
  );
  rmSync(play, { recursive: true, force: true });
});

test("FIRES: the freshness comparison uses the COMMITTER date, so a rewritten commit is stale again", () => {
  // A rebase or cherry-pick keeps the author date and rewrites the committer date. A record dated
  // against the ORIGINAL commit therefore predates the rewritten one and must stop vouching for it
  // — which is only true if the comparison reads %cI, never %aI.
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  commit(root, "two\n");
  recordFor(root, { offsetMs: 60_000 });
  assert.equal(advancePlayable({ root }).ok, true, "the record is fresh against this commit");

  // Rewrite the same content as a NEW commit dated later, with the old author date preserved.
  const authorIso = g(root, "show", "-s", "--format=%aI", "HEAD");
  g(root, "reset", "-q", "--hard", "HEAD~1");
  writeFileSync(join(root, "a.txt"), "two\n");
  g(root, "add", "a.txt");
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "two", "--date", authorIso], { windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + 7_200_000).toISOString() },
  });
  const r = advancePlayable({ root });
  assert.equal(r.ok, false, "the same record must now be stale against the REWRITTEN commit");
  assert.match(r.why, /BEFORE .* was committed/);
  rmSync(play, { recursive: true, force: true });
});

test("FIRES: advance REFUSES a failing smoke", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  recordFor(root, { smoke: false });
  const r = advancePlayable({ root });
  assert.equal(r.ok, false);
  assert.equal(r.verdict.status, "fail");
  assert.match(r.why, /`smoke` is recorded as NOT ok/);
  assert.notEqual(g(play, "rev-parse", "HEAD"), target);
  rmSync(play, { recursive: true, force: true });
});

test("FIRES: advance REFUSES while the playable checkout has uncommitted edits", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  recordFor(root);
  writeFileSync(join(play, "a.txt"), "somebody was working in here\n");
  const r = advancePlayable({ root });
  assert.equal(r.ok, false);
  assert.match(r.why, /meant to be read-only/);
  assert.notEqual(g(play, "rev-parse", "HEAD"), target);
  rmSync(play, { recursive: true, force: true });
});

test("PASSES: advance moves on a fresh, green record and stamps the evidence", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  recordFor(root);
  const r = advancePlayable({ root });
  assert.equal(r.ok, true, r.why);
  assert.equal(g(play, "rev-parse", "HEAD"), target);
  assert.equal(playableStatus({ root }).state, "current");
  assert.equal(r.verdict.status, "pass");
  assert.equal(
    r.verdict.checked,
    REQUIRED_SECTIONS.length,
    "the pass must rest on every required section, and say so",
  );
  assert.equal(r.verdict.of, REQUIRED_SECTIONS.length);

  const saved = readState(root);
  assert.equal(saved.commit, target);
  assert.equal(saved.evidence.smoke.ok, true);
  assert.equal(saved.forced, undefined, "a verified advance must never be stamped forced");
  rmSync(play, { recursive: true, force: true });
});

test("--force moves without evidence, SAYS SO in the registry, and never reports green", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  const target = commit(root, "two\n");
  const r = advancePlayable({ root, force: true });
  assert.equal(r.ok, true, "the move happens — that is what --force buys");
  assert.equal(r.forced, true);
  assert.match(r.why, /FORCED/);
  assert.equal(g(play, "rev-parse", "HEAD"), target);
  // The bypass is AUDITED, not APPROVED: nothing here records who decided, so the verdict must not
  // be a pass. A `[V]` on a forced advance would launder an unverified checkout into a green line.
  assert.equal(r.verdict.status, "unverifiable");
  assert.equal(r.verdict.checked, 0);

  const saved = readState(root);
  assert.equal(saved.forced, true, "an unverified advance must be visibly unverified afterwards");
  assert.equal(saved.evidence, null, "and must never carry an evidence object it did not have");
  rmSync(play, { recursive: true, force: true });
});

test("--force on an ALREADY-verified commit is a real pass, not a forced one", () => {
  // `forced` must mean "moved without evidence", never "was passed --force". Otherwise a habitual
  // --force would stamp every advance as unverified and the flag would stop carrying information.
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  commit(root, "two\n");
  recordFor(root);
  const r = advancePlayable({ root, force: true });
  assert.equal(r.forced, false);
  assert.equal(r.verdict.status, "pass");
  assert.equal(readState(root).forced, undefined);
  rmSync(play, { recursive: true, force: true });
});

test("advance with nothing registered refuses rather than inventing a checkout", () => {
  const r = advancePlayable({ root: repo() });
  assert.equal(r.ok, false);
  assert.equal(r.verdict.status, "fail");
  assert.match(r.why, /no playable checkout is registered/);
});

// ── adopt ───────────────────────────────────────────────────────────────────

test("adopt registers an existing worktree; a foreign or non-worktree path is refused", () => {
  const root = repo();
  const play = `${root}-play`;
  g(root, "worktree", "add", "--detach", "-q", play, "HEAD");

  assert.equal(adoptPlayable({ root, path: play }).ok, true);
  assert.equal(playableStatus({ root }).state, "current");
  assert.equal(
    readState(root).evidence,
    null,
    "an adopted checkout's commit was never verified BY THIS TOOL, and the registry must not pretend otherwise",
  );

  const notAWorktree = makeTempDir("pw-plain-");
  const refusedPlain = adoptPlayable({ root, path: notAWorktree });
  assert.equal(refusedPlain.ok, false);
  assert.equal(refusedPlain.verdict.status, "fail");
  // Another repository's worktree is a checkout this repo cannot move.
  const other = repo();
  assert.match(adoptPlayable({ root, path: other }).why, /not a worktree of this repository/);
  rmSync(play, { recursive: true, force: true });
});

// ── the CLI ─────────────────────────────────────────────────────────────────

const cli = (args) => {
  try {
    return {
      code: 0,
      out: execFileSync(
        process.execPath,
        [join(ROOT, ".playdreams/scripts/playable-worktree.mjs"), ...args],
        { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    };
  } catch (e) {
    return { code: e.status, out: String(e.stdout ?? ""), err: String(e.stderr ?? "") };
  }
};

test("the CLI exits UNVERIFIABLE when there is no running copy, and 0 once there is", () => {
  const root = repo();
  const play = `${root}-play`;
  const none = cli(["status", "--root", root]);
  assert.equal(none.code, EXIT.unverifiable, "no subject is not a failure, and is never a pass");
  assert.match(none.err, /\[\?\] UNVERIFIABLE/);
  assert.equal(cli(["create", "--root", root, "--path", play]).code, EXIT.pass);
  const ok = cli(["status", "--root", root]);
  assert.equal(ok.code, EXIT.pass);
  assert.match(ok.out, /\[V\] PASS: 1 of 1 playable checkout\(s\) \[current\]/);
  rmSync(play, { recursive: true, force: true });
});

test("the CLI exits FAIL when the registered checkout is broken", () => {
  const root = repo();
  const play = `${root}-play`;
  createPlayable({ root, path: play });
  rmSync(play, { recursive: true, force: true });
  const r = cli(["status", "--root", root]);
  assert.equal(r.code, EXIT.fail);
  assert.match(r.err, /\[X\] FAIL/);
});

test("--json records the verdict, denominator included", () => {
  const root = repo();
  const out = join(root, "out/status.json");
  cli(["status", "--root", root, "--json", out]);
  const j = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(j.state, "none");
  assert.equal(j.verdict.status, "unverifiable");
  assert.equal(typeof j.verdict.of, "number", "a verdict without a denominator is not a verdict");
});

test("an unknown command or flag exits 2 rather than doing something adjacent", () => {
  assert.equal(cli(["wander"]).code, 2);
  assert.equal(cli(["status", "--nope"]).code, 2);
  assert.equal(
    cli([]).code,
    2,
    "no arguments prints usage and fails — a bare invocation must not be read as `status`",
  );
});

test("every state the module can report is in the declared enum", () => {
  const root = repo();
  assert.ok(PLAYABLE_STATES.includes(playableStatus({ root }).state));
  assert.ok(
    PLAYABLE_STATES.includes(playableStatus({ root: makeTempDir("pw-x-") }).state),
  );
});
