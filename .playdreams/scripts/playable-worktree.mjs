#!/usr/bin/env node
// playable-worktree — THE DIRECTOR ALWAYS HAS A RUNNING VERSION.
//
//   node .playdreams/scripts/playable-worktree.mjs status  [--root <dir>] [--json <out>]
//   node .playdreams/scripts/playable-worktree.mjs create  --path <dir> [--at <ref>]
//   node .playdreams/scripts/playable-worktree.mjs adopt   --path <dir>
//   node .playdreams/scripts/playable-worktree.mjs advance [--to <ref>] [--force]
//
// WHY IT EXISTS. Every gate in this harness proves the game RUNS; almost nothing proves it PLAYS
// RIGHT. On the R&D run that produced this file, PLAYING THE BUILD was empirically the most
// effective gameplay-defect detector the harness had — the automated fidelity layer caught one of
// four real defects, and a human playing the build found the other three. And that detector kept
// being switched off by the harness's own operation: dispatched agents edit the one working tree,
// so the human's editor copy broke at arbitrary moments mid-edit.
//
// The harness already had the isolation mechanism: the `Agent` tool takes `isolation: "worktree"`.
// What it had nowhere was a REASON TO USE IT, a place to record that a playable checkout exists,
// or any rule about when it may move. This is that place.
//
// WHAT IS DECIDABLE HERE, AND WHAT IS NOT.
//
//   NOT decidable: "should THIS dispatch be isolated?" A `Task` payload carries a prompt, not an
//   intent, so no hook can read "this one authors game code while a human is playing" off it with
//   any reliability — and a hook that guessed would either block research dispatches or wave
//   through the implementer it exists to catch. That half is doctrine (harness-doctrine.md
//   § Shared tree, and `_agent-operating-model.md`), and it is doctrine honestly, not as a shrug.
//
//   DECIDABLE, and therefore here: whether a pinned playable checkout EXISTS, WHERE it is, WHAT
//   commit it holds, HOW FAR BEHIND the shared tree it has fallen, whether that commit is still on
//   the shared tree's history at all — and, the load-bearing one, WHETHER THE COMMIT IT IS ABOUT TO
//   MOVE TO WAS ACTUALLY VERIFIED. `advance` is FAIL-CLOSED on that evidence: no verification
//   record, a failing one, or one that ran BEFORE the commit it claims to vouch for, and the
//   playable checkout does not move. A playable checkout advanced onto an unverified commit is not
//   a playable checkout; it is a second broken tree.
//
// THE EVIDENCE IS THE ONE THE HARNESS ALREADY WRITES — `.playdreams/var/state/feature-verify.json`,
// the record the turn-end gate reads and `feature-verify-record.mjs` is the sole writer of
// (`smoke.ok`, `tests.ok`, and the `ranAt` that `stampFreshness` puts on every section). No new
// ledger, no new stamping ceremony, and nothing an agent can assert by hand that a runner did not
// write.
//
// FRESHNESS IS COMPARED AGAINST THE COMMIT'S OWN TIME. A record that ran before the target commit
// verified something older, and "there is a green record somewhere" is exactly the shape of check
// this harness keeps producing by accident. Committer date is used rather than author date because
// a rebase or a cherry-pick rewrites when the code actually landed.
//
// `--force` IS AN AUDITED BYPASS, NOT AN APPROVED ONE. It is a plain boolean: it moves the checkout
// with no valid evidence and stamps `forced: true` in the registry, so the bypass is visible
// afterwards to anyone who reads it. It is NOT an approval — nothing here records WHO decided, or
// that anyone decided at all. An approval-witness (a bypass that must carry a recorded human
// decision, the way the gate ledger records a gate) was proposed alongside this and NOT built; that
// half is missing, and this comment is the only place that says so. A forced advance is therefore
// reported `unverifiable`, never green.
//
// IT FITS BESIDE THE SHARED-TREE RULES, IT DOES NOT REPLACE THEM. Nothing here commits, stages,
// amends, or touches the shared checkout's index — `create`/`adopt`/`advance` only ever move a
// SEPARATE detached worktree. The `git commit -- <paths>` / never `-a` / never `--amend` discipline
// is untouched and still applies to whoever is committing.
//
// EXIT CODES follow the shared verdict contract (`verdict.mjs`: 0 pass / 1 fail / 2 unverifiable);
// `absent` (3) is deliberately unused — every input here is discovered, never declared by name, so
// there is no caller declaration that could be wrong. One overlap is stated rather than hidden:
// a USAGE error (unknown command, unrecognised flag, no arguments) also exits 2, matching the
// convention the rest of this tree's CLIs use. The printed line always disambiguates — a usage
// error prints `[X] unrecognised …` on stderr, an unverifiable prints the `[?] UNVERIFIABLE:`
// verdict line — and no path exits 0 without a real census behind it, which is the property that
// matters.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const SCHEMA_VERSION = 1;

export const TOOL = "playable-worktree";

// Under `var/state/`, which is gitignored — and that is right rather than unfortunate. The path of
// a machine-local checkout is a fact about ONE box; committing it would push one developer's
// directory layout into every clone of the game.
export const PLAYABLE_STATE = `${STATE_DIR}/playable-worktree.json`;

// The verification sections `advance` rests on. This is the DENOMINATOR on its verdict line: the
// number of sections that had to be green and fresh, so "checked 2 of 2" can never be printed by a
// run that looked at one of them.
export const REQUIRED_SECTIONS = ["smoke", "tests"];

// Every state a playable checkout can be in. There is no state meaning "probably fine".
export const PLAYABLE_STATES = [
  "none", // nothing registered and nothing discoverable
  "unregistered", // a detached worktree exists that nobody recorded — offer `adopt`
  "current", // registered, on disk, holding the shared tree's HEAD
  "behind", // registered, on disk, holding an ancestor of HEAD
  "diverged", // registered, on disk, holding a commit that is NOT on HEAD's history
  "broken", // registered and the path is gone, or the worktree is not a worktree
  "unknown", // git could not be asked. NEVER reported as any of the above.
];

const readJson = (p) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  } catch {
    return null;
  }
};

/** `git` with no shell, so a path with a space or an `&` cannot become two arguments. */
export function git(root, args) {
  try {
    return {
      ok: true,
      out: execFileSync("git", ["-C", root, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim(),
    };
  } catch (e) {
    return {
      ok: false,
      out: "",
      why: String(e?.stderr || e?.message || e)
        .trim()
        .split("\n")[0],
    };
  }
}

// ── verdict helpers ──────────────────────────────────────────────────────────
// One playable checkout is the whole population for `status` / `create` / `adopt`; `advance`'s
// population is the verification sections it had to clear.

const CHECKOUT_UNIT = "playable checkout(s)";
const SECTION_UNIT = "verification section(s)";

const passOne = (subject, detail) =>
  verdict({ status: "pass", checked: 1, of: 1, unit: CHECKOUT_UNIT, subject, detail });
const failOne = (subject, reason) =>
  verdict({ status: "fail", checked: 0, of: 1, unit: CHECKOUT_UNIT, subject, reason });
const nothingToCheck = (subject, reason) =>
  unverifiable(reason, { of: 0, unit: CHECKOUT_UNIT, subject });

// ── the registry ─────────────────────────────────────────────────────────────

export function readState(root) {
  return readJson(join(root, PLAYABLE_STATE));
}

/** Atomic write — a half-written registry would make `status` report `broken` on a healthy tree. */
export function writeState(root, state) {
  const target = join(root, PLAYABLE_STATE);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...state }, null, 2)}\n`);
    renameSync(tmp, target);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* nothing to clean */
    }
    throw e;
  }
  return target;
}

/**
 * Every worktree git knows about except the shared checkout itself and the harness's own
 * short-lived agent worktrees under `.claude/worktrees/`. A dispatched agent's isolation worktree
 * is emphatically NOT a playable checkout — it is the thing a playable checkout exists to be safe
 * from — so it must never be discovered as one.
 */
export function listWorktrees(root) {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return { ok: false, why: r.why, worktrees: [] };
  const worktrees = [];
  let cur = null;
  for (const line of r.out.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = {
        path: line.slice(9).trim().replaceAll("\\", "/"),
        head: null,
        detached: false,
        branch: null,
      };
      worktrees.push(cur);
    } else if (cur && line.startsWith("HEAD ")) cur.head = line.slice(5).trim();
    else if (cur && line === "detached") cur.detached = true;
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).trim();
  }
  const self = resolve(root).replaceAll("\\", "/").toLowerCase();
  return {
    ok: true,
    worktrees: worktrees.filter(
      (w) => w.path.toLowerCase() !== self && !w.path.toLowerCase().includes("/.claude/worktrees/"),
    ),
  };
}

// ── the evidence ─────────────────────────────────────────────────────────────

/**
 * May the playable checkout move to `sha`? FAIL-CLOSED on every path: an absent record, an
 * unparseable one, a failing one, one with no `ranAt`, or one that ran before the commit.
 *
 * Returns `{ ok, why, evidence }`. `ok:true` requires all of it; there is no partial credit and no
 * "verified enough".
 */
export function verificationFor(root, { sha, commitIso, record = undefined } = {}) {
  const rec = record !== undefined ? record : readJson(join(root, FEATURE_VERIFY));
  const no = (why) => ({ ok: false, why, evidence: null });
  const short = String(sha ?? "").slice(0, 8);

  if (!rec || typeof rec !== "object")
    return no(
      `${FEATURE_VERIFY} is absent or unreadable — nothing states that ${short} runs, and a playable checkout advanced onto an unverified commit is just a second broken tree`,
    );
  for (const section of REQUIRED_SECTIONS) {
    const s = rec[section];
    if (!s || typeof s !== "object")
      return no(`the verification record carries no \`${section}\` section`);
    if (s.ok !== true)
      return no(`\`${section}\` is recorded as NOT ok — the build does not pass its own gate`);
  }
  // The two sections may have run at different times; the OLDEST is what vouches for the commit,
  // because a fresh smoke beside a stale test suite is a stale verification.
  const stamps = REQUIRED_SECTIONS.map((s) => rec[s].ranAt ?? null);
  if (stamps.some((t) => !t))
    return no(
      "a verification section carries no `ranAt` — an undated record cannot be shown to have run after the commit, and an undatable record is not evidence",
    );
  const times = stamps.map((t) => Date.parse(t));
  if (times.some((t) => Number.isNaN(t)))
    return no(`a verification section's \`ranAt\` is not a date: ${stamps.join(" / ")}`);
  const oldest = Math.min(...times);
  const commitAt = Date.parse(commitIso);
  if (Number.isNaN(commitAt)) return no(`the commit time of ${short} could not be read`);
  if (oldest < commitAt)
    return no(
      `the verification ran at ${new Date(oldest).toISOString()}, BEFORE ${short} was committed at ${commitIso} — it vouches for older code`,
    );

  return {
    ok: true,
    why: `smoke and tests both ok, oldest section ran ${new Date(oldest).toISOString()}, after the commit at ${commitIso}`,
    evidence: {
      smoke: { ok: true, ranAt: rec.smoke.ranAt },
      tests: { ok: true, ranAt: rec.tests.ranAt },
      // Recorded because it is useful, never required: a headless project legitimately has none,
      // and demanding one would make this refuse on boxes where the rule is not the problem.
      capture: rec.capture?.pngPath ?? null,
    },
  };
}

// ── status ───────────────────────────────────────────────────────────────────

export function playableStatus({ root = ".", state = undefined, worktrees = undefined } = {}) {
  const reg = state !== undefined ? state : readState(root);
  const head = git(root, ["rev-parse", "HEAD"]);
  if (!head.ok) {
    const why = `git could not be asked about this checkout (${head.why}) — the playable checkout's state is UNKNOWN, which is not the same as fine`;
    return {
      schemaVersion: SCHEMA_VERSION,
      state: "unknown",
      ok: false,
      why,
      verdict: nothingToCheck("unknown", why),
      registered: reg ?? null,
      head: null,
    };
  }

  const wt = worktrees !== undefined ? worktrees : listWorktrees(root);

  if (!reg?.path) {
    // Nothing recorded. A detached worktree already sitting there is the common case on a project
    // where somebody set this up by hand — report it as ADOPTABLE rather than as nothing.
    const candidate = (wt.worktrees ?? []).find((w) => w.detached);
    const pinState = candidate ? "unregistered" : "none";
    const why = candidate
      ? `a detached worktree at ${candidate.path} looks like a playable checkout but nothing records it — \`adopt --path <dir>\` registers it so the harness can keep it current`
      : "no playable checkout — the director has no guaranteed-running copy while agents edit this tree. `create --path <dir>` makes one";
    // UNVERIFIABLE, not fail: there is no registered subject in front of the instrument. Most
    // projects legitimately never create one, so this is not a defect — but it is emphatically not
    // green either, and `[?]` is the only mark that says both.
    return {
      schemaVersion: SCHEMA_VERSION,
      state: pinState,
      ok: false,
      why,
      verdict: nothingToCheck(pinState, why),
      registered: null,
      candidate: candidate ?? null,
      head: head.out,
    };
  }

  const path = isAbsolute(reg.path) ? reg.path : join(root, reg.path);
  if (!existsSync(path) || !existsSync(join(path, ".git"))) {
    const why = `the registry names ${reg.path} and there is no worktree there — the director's running copy is gone and nothing said so`;
    return {
      schemaVersion: SCHEMA_VERSION,
      state: "broken",
      ok: false,
      why,
      verdict: failOne("broken", why),
      registered: reg,
      head: head.out,
    };
  }

  const at = git(path, ["rev-parse", "HEAD"]);
  if (!at.ok) {
    const why = `git could not read ${reg.path} (${at.why})`;
    return {
      schemaVersion: SCHEMA_VERSION,
      state: "unknown",
      ok: false,
      why,
      verdict: nothingToCheck("unknown", why),
      registered: reg,
      head: head.out,
    };
  }

  // Is the pinned commit still ON this branch's history? A rebase or a force-push leaves the
  // playable checkout on a commit that no longer exists in the line of work, and "3 commits
  // behind" would be a comfortable lie about it.
  const ancestor = git(root, ["merge-base", "--is-ancestor", at.out, head.out]);
  const behind = git(root, ["rev-list", "--count", `${at.out}..${head.out}`]);
  const pinState = at.out === head.out ? "current" : ancestor.ok ? "behind" : "diverged";

  const why =
    pinState === "current"
      ? `playable checkout at ${reg.path} holds HEAD (${head.out.slice(0, 8)})`
      : pinState === "behind"
        ? `playable checkout at ${reg.path} is pinned to ${at.out.slice(0, 8)}, ${behind.ok ? behind.out : "?"} commit(s) behind HEAD — advance it when a commit passes verification`
        : `playable checkout at ${reg.path} holds ${at.out.slice(0, 8)}, which is NOT on HEAD's history — a rebase or a force-push stranded it`;

  return {
    schemaVersion: SCHEMA_VERSION,
    state: pinState,
    // `ok` means "the director has a running copy", which `behind` satisfies — being behind is the
    // DESIGNED condition of a pinned checkout, not a fault. `diverged` does not: that commit is no
    // longer on the line of work at all.
    ok: pinState === "current" || pinState === "behind",
    why,
    verdict: pinState === "diverged" ? failOne(pinState, why) : passOne(pinState, why),
    registered: reg,
    head: head.out,
    pinned: at.out,
    behind: behind.ok ? Number(behind.out) : null,
    worktrees: wt.worktrees ?? [],
  };
}

// ── create / adopt / advance ─────────────────────────────────────────────────

export function createPlayable({ root = ".", path, at = "HEAD", now = () => new Date() } = {}) {
  const refuse = (why) => ({ ok: false, why, verdict: failOne("create", why) });
  if (!path) return refuse("create needs --path <dir>");
  const abs = isAbsolute(path) ? path : resolve(root, path);
  if (existsSync(abs))
    return refuse(`${abs} already exists — use \`adopt --path <dir>\` if it is already a worktree`);

  const sha = git(root, ["rev-parse", at]);
  if (!sha.ok) return refuse(`cannot resolve "${at}": ${sha.why}`);
  // DETACHED, deliberately. A branch here would drift, be committed onto, and turn the director's
  // read-only playable copy into a second place work happens.
  const add = git(root, ["worktree", "add", "--detach", abs, sha.out]);
  if (!add.ok) return refuse(`git worktree add failed: ${add.why}`);

  writeState(root, {
    path: abs.replaceAll("\\", "/"),
    commit: sha.out,
    createdAt: now().toISOString(),
    advancedAt: now().toISOString(),
    evidence: null,
    note: "The director's playable checkout. DETACHED and READ-ONLY: never commit here, never edit here. It moves only via `playable-worktree.mjs advance`, and only onto a commit whose verification record post-dates it.",
  });
  const why = `created a detached playable checkout at ${abs} on ${sha.out.slice(0, 8)}`;
  // The census subject here is the REGISTRATION, not the commit's verification — `create` makes no
  // claim about whether that commit runs, and the registry records `evidence: null` to say so.
  return { ok: true, path: abs, commit: sha.out, why, verdict: passOne("create", why) };
}

export function adoptPlayable({ root = ".", path, now = () => new Date() } = {}) {
  const refuse = (why) => ({ ok: false, why, verdict: failOne("adopt", why) });
  if (!path) return refuse("adopt needs --path <dir>");
  const abs = isAbsolute(path) ? path : resolve(root, path);
  if (!existsSync(join(abs, ".git")))
    return refuse(`${abs} is not a git worktree — nothing to adopt`);
  const known = listWorktrees(root);
  if (
    known.ok &&
    !known.worktrees.some((w) => w.path.toLowerCase() === abs.replaceAll("\\", "/").toLowerCase())
  )
    return refuse(
      `${abs} is not a worktree of this repository — adopting it would register a checkout this repo cannot move`,
    );
  const sha = git(abs, ["rev-parse", "HEAD"]);
  if (!sha.ok) return refuse(`cannot read HEAD in ${abs}: ${sha.why}`);

  writeState(root, {
    path: abs.replaceAll("\\", "/"),
    commit: sha.out,
    createdAt: now().toISOString(),
    advancedAt: now().toISOString(),
    adopted: true,
    evidence: null,
    note: "Adopted an existing checkout. Its current commit was NOT verified by this tool — `evidence` is null until the first `advance`.",
  });
  const why = `adopted ${abs} at ${sha.out.slice(0, 8)}`;
  return { ok: true, path: abs, commit: sha.out, why, verdict: passOne("adopt", why) };
}

/**
 * Move the playable checkout to `to` (default the shared tree's HEAD) — but ONLY when the
 * verification record post-dates that commit and passes. `force` moves anyway and STAMPS that it
 * was forced, so the registry never claims an unverified advance was a verified one.
 */
export function advancePlayable({
  root = ".",
  to = "HEAD",
  force = false,
  now = () => new Date(),
} = {}) {
  const sectionFail = (why) => ({
    ok: false,
    why,
    verdict: verdict({
      status: "fail",
      checked: 0,
      of: REQUIRED_SECTIONS.length,
      unit: SECTION_UNIT,
      subject: "advance",
      reason: why,
    }),
  });

  const reg = readState(root);
  if (!reg?.path)
    return sectionFail(
      "no playable checkout is registered — `create --path <dir>` or `adopt --path <dir>` first",
    );
  const abs = isAbsolute(reg.path) ? reg.path : join(root, reg.path);
  if (!existsSync(join(abs, ".git")))
    return sectionFail(`the registered playable checkout at ${reg.path} is gone`);

  const sha = git(root, ["rev-parse", to]);
  if (!sha.ok) return sectionFail(`cannot resolve "${to}": ${sha.why}`);
  const when = git(root, ["show", "-s", "--format=%cI", sha.out]);
  if (!when.ok)
    return sectionFail(`cannot read the commit time of ${sha.out.slice(0, 8)}: ${when.why}`);

  const v = verificationFor(root, { sha: sha.out, commitIso: when.out });
  if (!v.ok && !force) {
    const why = `REFUSED — ${v.why}. Run the runtime gate on this commit, or pass --force to move anyway (which is recorded as forced).`;
    return { ...sectionFail(why), blocked: true, verification: v };
  }

  // A dirty playable checkout means somebody has been working in the director's read-only copy.
  // Checking out over it would destroy their edits, so it is refused rather than resolved.
  const dirty = git(abs, ["status", "--porcelain"]);
  if (!dirty.ok) return sectionFail(`cannot read the playable checkout's status: ${dirty.why}`);
  if (dirty.out)
    return sectionFail(
      `${reg.path} has uncommitted changes — it is meant to be read-only; nothing here will check out over somebody's edits`,
    );

  const co = git(abs, ["checkout", "--detach", sha.out]);
  if (!co.ok) return sectionFail(`git checkout in the playable checkout failed: ${co.why}`);

  writeState(root, {
    ...reg,
    commit: sha.out,
    advancedAt: now().toISOString(),
    forced: force && !v.ok ? true : undefined,
    evidence: v.ok ? v.evidence : null,
    evidenceWhy: v.why,
  });
  const forced = force && !v.ok;
  const why = v.ok
    ? `advanced ${reg.path} to ${sha.out.slice(0, 8)} — ${v.why}`
    : `FORCED ${reg.path} to ${sha.out.slice(0, 8)} with NO valid verification (${v.why}). Recorded as forced.`;
  return {
    // `ok` reports that the MOVE happened. The verdict reports what vouches for it, and on a forced
    // advance nothing does — so the move succeeds and the line is `[?]`, never `[V]`. Forcing
    // buys the move; it does not buy a green report.
    ok: true,
    forced,
    commit: sha.out,
    why,
    verdict: forced
      ? unverifiable(why, { of: REQUIRED_SECTIONS.length, unit: SECTION_UNIT, subject: "advance" })
      : verdict({
          status: "pass",
          checked: REQUIRED_SECTIONS.length,
          of: REQUIRED_SECTIONS.length,
          unit: SECTION_UNIT,
          subject: "advance",
          detail: why,
        }),
  };
}

const USAGE = `playable-worktree — the director always has a running version.

  node .playdreams/scripts/playable-worktree.mjs status  [--root <dir>] [--json <out>]
  node .playdreams/scripts/playable-worktree.mjs create  --path <dir> [--at <ref>]
  node .playdreams/scripts/playable-worktree.mjs adopt   --path <dir>
  node .playdreams/scripts/playable-worktree.mjs advance [--to <ref>] [--force]

Keeps a SEPARATE, detached, read-only checkout pinned to the last commit that
passed verification, so the human playing the build is never looking at a tree an
agent is mid-edit in. Playing the build is this harness's most effective
gameplay-defect detector; agents editing the shared tree is what kept switching it
off.

\`advance\` FAILS CLOSED: it moves only when .playdreams/var/state/feature-verify.json
records smoke AND tests ok with a \`ranAt\` LATER than the target commit's own
committer date. Absent, failing, undated or stale evidence refuses the move.
--force is an AUDITED bypass, not an approved one: it moves anyway, stamps
\`forced\` in the registry, and reports UNVERIFIABLE rather than pass.

States: ${PLAYABLE_STATES.join(" | ")}. Exit codes follow the verdict contract
(0 pass / 1 fail / 2 unverifiable); a usage error also exits 2.`;

const COMMANDS = new Set(["status", "create", "adopt", "advance"]);
const FLAGS = new Set(["root", "path", "at", "to", "json", "force", "help", "h"]);
const BOOLEANS = new Set(["force", "help", "h"]);

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h") || !argv.length) {
    console.log(USAGE);
    process.exit(argv.length ? 0 : 2);
  }
  const { unknownFlags } = await import("./footage-camera.mjs");
  const stray = unknownFlags(
    argv.filter((a) => a.startsWith("--")),
    FLAGS,
    BOOLEANS,
  );
  if (stray.length) {
    console.error(`[X] unrecognised flag(s): ${stray.join(" ")}\n\n${USAGE}`);
    process.exit(2);
  }
  const cmd = argv.find((a) => !a.startsWith("--"));
  if (!COMMANDS.has(cmd ?? "")) {
    console.error(`[X] unknown command "${cmd ?? ""}" (${[...COMMANDS].join(" | ")})\n\n${USAGE}`);
    process.exit(2);
  }

  const root = flag("root") ?? ".";
  let r;
  if (cmd === "status") r = playableStatus({ root });
  else if (cmd === "create")
    r = createPlayable({ root, path: flag("path"), at: flag("at") ?? "HEAD" });
  else if (cmd === "adopt") r = adoptPlayable({ root, path: flag("path") });
  else r = advancePlayable({ root, to: flag("to") ?? "HEAD", force: argv.includes("--force") });

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(r, null, 2)}\n`);
  }
  process.exit(report(TOOL, r.verdict));
}
