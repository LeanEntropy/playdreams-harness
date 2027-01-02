/**
 * PreToolUse (Bash, PowerShell): a `git commit` that includes the design log may not DROP a ruling
 * committed at HEAD, nor introduce a duplicate ruling number.
 *
 * THE HAZARD, OBSERVED LIVE (I172 I179 I254 I255). Parallel lanes append numbered rulings to one
 * shared design log. A lane whose working copy fell behind HEAD (another lane committed rulings
 * since) commits its copy by pathspec, and git records the copy WHOLE: the other lane's committed
 * rulings are deleted in an unrelated commit, silently. Two lanes also stamped ruling 337 two
 * minutes apart. The log is "supersede, never edit", so a commit that removes a committed ruling
 * is the stale-copy signature, never a legitimate edit.
 *
 * WHAT IS JUDGED. The text the commit would record for each existing design log (DESIGN_LOG, its
 * legacy homes, docs/design-log.md): the WORKING copy when the commit names it by pathspec (or a
 * directory holding it, or `.`), runs `-a`, or follows a `git add` of it in the same command; the
 * INDEX copy otherwise. A log deleted there commits as empty, so dropping the file drops its rulings
 * too. Logs are located from the repo's top level (`git rev-parse --show-toplevel` from the dir the
 * commit runs in, `-C` included) and pathspecs resolve against that dir, so a commit run from a
 * subdirectory is judged the same. Rulings are parsed by scripts/design-ruling.mjs. Zero spawns when
 * the command is not a `git commit`; otherwise two git reads, plus one or two per log HEAD holds.
 * Fails OPEN when git cannot answer (no HEAD, not a repo). Spelling-level, with stash-scope-gate's
 * lexer and its known misses.
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Never throws.
 */
import { existsSync, readFileSync } from "node:fs";
import { droppedRulings, newDuplicates } from "../scripts/design-ruling.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { execFileSync } from "../scripts/lib/env-child.mjs";
import { DESIGN_LOG, legacyChain } from "../scripts/paths.mjs";
import { gitInvocation, lex } from "./stash-scope-gate.mjs";
import { isInside, resolveDestination } from "./worktree-scope-gate.mjs";

const LOGS = [DESIGN_LOG, ...legacyChain(DESIGN_LOG), "docs/design-log.md"];
// `git commit` options that take a separate value: their value is never a pathspec.
const VALUED = new Set(
  "-m -F -C -c -t --message --file --reuse-message --reedit-message --template --author --date --cleanup --fixup --squash --trailer --pathspec-from-file -S --gpg-sign".split(
    " ",
  ),
);

const realGit = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** A commit segment's { all, paths } (paths: its pathspec operands), or null for anything else. */
export function commitArgs(tokens) {
  const inv = gitInvocation(tokens);
  if (inv?.sub !== "commit") return null;
  let all = false;
  const paths = [];
  let ended = false;
  for (let i = 0; i < inv.rest.length; i++) {
    const a = inv.rest[i];
    if (ended || !a.startsWith("-")) paths.push(a);
    else if (a === "--") ended = true;
    else if (VALUED.has(a)) i++;
    else if (a === "--all") all = true;
    else if (/^-[A-Za-z]+$/.test(a)) {
      // A short cluster (`-am msg`, `-amsg`): letters until the first valued one, whose value is
      // the cluster's rest or, when it ends the cluster, the next word.
      const v = a.slice(1).search(/[mFCctS]/);
      const flags = v === -1 ? a.slice(1) : a.slice(1, v + 1);
      if (flags.includes("a")) all = true;
      if (v !== -1 && v === a.length - 2) i++;
    }
  }
  return { all, paths, dir: inv.dir };
}

// A pathspec as an absolute path (resolved against the dir git runs in), or ANY for a glob or a
// pathspec-magic spelling (`:/`, `:(top)…`), which this gate cannot bound: it covers every log.
const ANY = "*";
const absSpec = (spec, base) =>
  /[*?[]/.test(spec) || spec.startsWith(":") ? ANY : resolveDestination(spec, base);
const covers = (spec, abs) => spec === ANY || isInside(abs, spec);
function reason(rel, dropped, dups) {
  const lines = [`BLOCKED (design-log-commit-gate): this commit of ${rel} would`];
  if (dropped.length)
    lines.push(
      `  DELETE ${dropped.length} ruling(s) committed at HEAD: ${dropped.map((r) => r.n).join(", ")}.`,
      "  Your copy is behind HEAD (another lane committed them). Copy your new entry out, run",
      `  \`git checkout HEAD -- ${rel}\`, re-append the entry, then commit.`,
    );
  if (dups.length)
    lines.push(`  ADD duplicate ruling number(s): ${dups.map((d) => d.n).join(", ")}.`);
  lines.push(
    "  Number rulings with `node .playdreams/scripts/design-ruling.mjs next` (locked, shared by",
    "  worktrees). The log is supersede-never-edit; a deliberate removal is the director's call",
    "  (the `!` prefix).",
  );
  return lines.join("\n");
}

// The pathspecs a `git add` segment stages, absolute (`-A`, `-u`, `--all` stage everything).
function addedPaths(seg, cwd) {
  const inv = gitInvocation(seg);
  if (inv?.sub !== "add") return [];
  const base = inv.dir ? resolveDestination(inv.dir, cwd) : cwd;
  if (inv.rest.some((a) => /^(?:-A|-u|--all|--update)$/.test(a))) return [ANY];
  return inv.rest.filter((a) => !a.startsWith("-")).map((a) => absSpec(a, base) ?? ANY);
}

const tryGit = (git, args, dir) => {
  try {
    return git(args, dir);
  } catch {
    return null;
  }
};

function judge(seg, cwd, git, added) {
  const c = commitArgs(seg);
  if (!c) return null;
  const dir = c.dir ? resolveDestination(c.dir, cwd) : cwd; // where git runs: pathspecs' base
  if (!dir) return null;
  // The repo's top level, and the logs HEAD holds: a log deleted from the working tree or the index
  // still has committed rulings to lose. Either read failing = no repo / no HEAD: fail open.
  const top = resolveDestination(tryGit(git, ["rev-parse", "--show-toplevel"], dir)?.trim(), null);
  if (!top) return null;
  const atHead = tryGit(git, ["ls-tree", "--name-only", "HEAD", "--", ...LOGS], top);
  if (!atHead) return null; // no HEAD, or HEAD holds no design log
  const tracked = new Set(atHead.split(/\r?\n/).filter(Boolean));
  const specs = c.paths.map((p) => absSpec(p, dir) ?? ANY);
  for (const rel of LOGS) {
    if (!tracked.has(rel)) continue; // nothing committed to lose
    const abs = resolveDestination(rel, top);
    if (specs.length && !specs.some((p) => covers(p, abs))) continue; // a pathspec commit leaving it out
    const working = c.all || [...specs, ...added].some((p) => covers(p, abs));
    const head = tryGit(git, ["show", `HEAD:${rel}`], top);
    if (head === null) continue;
    let next;
    if (working)
      next = existsSync(abs) ? readFileSync(abs, "utf8") : ""; // deleted: commits as gone
    else {
      next = tryGit(git, ["show", `:${rel}`], top);
      if (next === null) {
        // Not readable from the index: a staged deletion when ls-files lists nothing, else fail open.
        const staged = tryGit(git, ["ls-files", "--cached", "--", rel], top);
        if (staged !== "") continue;
        next = "";
      }
    }
    if (next === head) continue;
    const dropped = droppedRulings(head, next);
    const dups = newDuplicates(head, next);
    if (dropped.length || dups.length) return reason(rel, dropped, dups);
  }
  return null;
}

export function decide(payload, { git = realGit } = {}) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !cmd.includes("commit")) return { block: false };
  let cwd = resolveDestination(
    payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? process.cwd(),
    null,
  );
  const added = []; // staged earlier in this command (`git add x && git commit`)
  for (const seg of lex(cmd)) {
    if (seg[0] === "cd" || /^(?:set-location|sl|pushd|push-location)$/i.test(seg[0] ?? "")) {
      cwd = resolveDestination(seg.at(-1), cwd);
      continue;
    }
    if (!cwd) return { block: false };
    added.push(...addedPaths(seg, cwd));
    const r = judge(seg, cwd, git, added);
    if (r) return { block: true, reason: r };
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
