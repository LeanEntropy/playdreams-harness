// In a game project, no agent writes, edits, deletes, copies, moves, unpacks or downloads files over the
// harness's own scripts and checks (.playdreams/scripts, .playdreams/hooks; owner's decisions of 2026-12-25).
// The refusal is given by self-unlock-guard.mjs and, in the art-only install, by art-record-guard.mjs.
//   - Not in the harness's own development repository, nor in a clone of the public one that is no
//     game yet, where contributors change these folders (lib/dev-repo.mjs tells them apart).
//   - Adopting `<file>.harness-new`, which an update leaves behind, passes when its content is a known
//     release version (stock-hashes.json); an agent could have written the file itself.
//   - Copying from these folders, running and testing scripts, git, and the harness's own update,
//     install and engine commands (they write through Node) are untouched. So are node_modules, and the
//     files nothing loads (`a.mjs.bak`).
//   - Not seen: a program run from a file, code whose path is built while it runs, and an archive that is
//     not there yet or is packed as xz or 7z.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isBinaryPath } from "../../scripts/lib/binary-files.mjs";
import { codeWrites } from "../../scripts/lib/code-writes.mjs";
import { inContributorClone, inHarnessDevRepo } from "../../scripts/lib/dev-repo.mjs";
import { finds, formatted, foundWrites } from "../../scripts/lib/found-writes.mjs";
import { adoptsOnly, copiesOut } from "../../scripts/lib/harness-copy-shapes.mjs";
import { stripHeredocs } from "../../scripts/lib/shell-lex.mjs";
import { plainForm } from "../../scripts/lib/shell-plain-form.mjs";
import { dotnetChanges } from "../../scripts/lib/shell-readers.mjs";
import { globHits } from "../../scripts/lib/shell-tree-hits.mjs";
import { refusedForm } from "../../scripts/lib/shell-unwrap.mjs";
import { head, leaf, segments } from "../../scripts/lib/shell-write-args.mjs";
import { shellWriteTargets } from "../../scripts/lib/shell-write-targets.mjs";
import { unpackedPaths } from "./archive-names.mjs";
import { quotedSubs } from "./record-writes.mjs";

const DIRS = [".playdreams/scripts", ".playdreams/hooks"];
const INSIDE = /^(.*?)[\\/]\.playdreams[\\/](?:scripts|hooks)(?:[\\/]|$)/i;
const NAMED = /(?:^|[\\/])\.playdreams[\\/](?:scripts|hooks)(?:[\\/]|$)/i;
const COULD_REACH = /scripts|hooks|\.playdreams|\b(?:unzip|tar|expand-archive|find|xargs)\b/i; // in the command or in the folder it runs in
const SIDECAR = ".harness-new";
// Nothing here is loaded: `a.mjs.bak`, node_modules. Judged by where the path ends, `x/..` taken out.
const SPARE = /\.(?:harness-new|bak|orig)(?:\/|$)|\/node_modules(?:\/|$)/i;
const spare = (p, cwd) => {
  const text = slash(p);
  if (!/[$%`]|^~/.test(text))
    return SPARE.test(slash(resolve(cwd, text)).replace(/^.*?\/\.playdreams\//i, "/"));
  return !/(?:^|\/)\.\.(?:\/|$)/.test(text) && SPARE.test(text);
};
const TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const slash = (p) => String(p).replaceAll("\\", "/");
const fold = (p) => slash(p).replace(/\/+$/, "").toLowerCase();

const REASON =
  "BLOCKED (harness files): this would change, delete or put files over the harness's own " +
  "scripts or safety checks (.playdreams/scripts, .playdreams/hooks), so to allow it the user runs the " +
  "command with the `!` prefix in the prompt.\n" +
  "Agent: to get the released files, run node .playdreams/scripts/update-harness.mjs. Copying from these " +
  "folders, running their scripts and git are not refused.";
const TOOL_REASON =
  "BLOCKED (harness files): this would change the harness's own scripts or safety checks " +
  "(.playdreams/scripts, .playdreams/hooks), so to allow it the user makes the change in their own " +
  "editor, or runs a command for it with the `!` prefix in the prompt.\n" +
  "Agent: put your own scripts in another folder; for the released files, run " +
  "node .playdreams/scripts/update-harness.mjs.";
const SIDECAR_REASON =
  "BLOCKED (harness files): this .harness-new file is not a released version of the script it would " +
  "replace, so to adopt it the user runs the command with the `!` prefix in the prompt.\n" +
  "Agent: run the update again to get the released file, or adopt it in a command of its own.";
const ADOPT_REASON =
  "BLOCKED (harness files): this puts a .harness-new file in place in a way that cannot be checked " +
  "against the released version, so to allow it as it is the user runs the command with the `!` prefix " +
  "in the prompt.\n" +
  "Agent: adopt it in a command of its own, for example mv <file>.harness-new <file>.";
const ADOPTS =
  /\b(?:cp|mv|copy|move|copy-item|move-item|cpi|mi|install|rsync)\s[^;&|\n]*\.harness-new/i;

/** The project a folder belongs to: the nearest one above it that holds a .playdreams; or null. */
function projectOf(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".playdreams"))) return slash(at);
    if (dirname(at) === at) return null;
  }
}

/** A copy of some project, made to look at or try something: outside the session's project, and in no Git
 * repository or in the temporary folder. Elsewhere, with a repository of its own (a clone, a worktree), it can't be told from a real project, nor
 * without CLAUDE_PROJECT_DIR, which names the session's project: then it stays protected. */
function scratchCopy(dir, home) {
  if (
    !process.env.CLAUDE_PROJECT_DIR ||
    !home ||
    fold(dir) === fold(home) ||
    fold(dir).startsWith(`${fold(home)}/`)
  )
    return false;
  const inTemp = (d) => fold(d).startsWith(`${fold(tmpdir())}/`);
  if (inTemp(dir) && !inTemp(home)) return true; // a clone of the release to try something in
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return false;
    if (dirname(at) === at) return true;
  }
}

/** The hash stock-hashes.json holds for a file (install-into.mjs hashManaged; too slow to load here). */
export function releaseHash(rel, data) {
  const text = () =>
    String(data)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .trim();
  return createHash("sha256")
    .update(isBinaryPath(rel) ? data : text())
    .digest("hex");
}

function isReleased(file) {
  try {
    const root = INSIDE.exec(file)[1];
    const rel = file.slice(root.length + 1);
    const known = JSON.parse(readFileSync(join(root, ".playdreams/stock-hashes.json"), "utf8"));
    return known[rel].includes(releaseHash(rel, readFileSync(file + SIDECAR)));
  } catch {
    return false; // no sidecar, no list, or a file no release holds
  }
}

const COPY = /^(?:cp|mv|copy|move|copy-item|move-item|cpi|mi)$/;
const LOOKS = /^(?:cd|ls|echo|cat|diff|cmp|test|\[|for|get-content|get-childitem|set-location)$/;
/** The files that `cp X.harness-new X` lines replace, while nothing before them could write X. */
function adopted(cmd, cwd) {
  const out = [];
  let moved = false; // after a `cd`, only two paths written the same way are surely the same
  const same = (from, to) =>
    from === to + SIDECAR || (!moved && resolve(cwd, from) === resolve(cwd, to) + SIDECAR);
  const { segs, subs, paren } = segments(cmd);
  if (subs.length || paren) return out;
  for (const seg of segs) {
    const w = head(seg.w);
    const verb = leaf(w[0] ?? "");
    const paths = w
      .slice(1)
      .filter((v) => !/^-(?:-|-force|[fvp]+|force|path|literalpath|destination)$/i.test(v));
    const [from, to] = paths.map((p) => slash(p).replace(/^\.\//, ""));
    if (COPY.test(verb) && paths.length === 2 && same(from, to) && !seg.redirs.length) out.push(to);
    else if (!LOOKS.test(verb) || seg.redirs.length) break;
    moved ||= /^(?:cd|set-location)$/.test(verb);
  }
  return out;
}

const WORKTREE = /\/\.worktrees\/[^/]+$/;
/** `a/*.mjs.harness-new` as the files it stands for, each without the ending. */
function sidecars(path) {
  const [dir, name] = [dirname(path), basename(path)];
  if (!name.includes("*")) return [slash(path).slice(0, -SIDECAR.length)];
  const parts = name.split("*").map((s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`^${parts.join(".*")}$`);
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => re.test(n)) : [];
  return names.map((n) => slash(join(dir, n)).slice(0, -SIDECAR.length));
}

/** Would the command find one of the harness's own files or folders, and change it? */
function findsHarness(cmd, cwd, roots) {
  const specs = foundWrites(cmd);
  if (!specs.length) return false;
  const from = (dir, start) => fold(resolve(cwd, dir, start));
  const hit = (path, isDir) => specs.some((s) => finds(s, fold(path), from, isDir));
  const walk = (dir) =>
    hit(dir, true) ||
    (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).some((e) => {
      const at = `${dir}/${e.name}`;
      if (SPARE.test(`/${e.name}`)) return false;
      return e.isDirectory() ? walk(at) : hit(at, false);
    });
  return roots.some((r) => hit(`${r}/.playdreams`, true) || DIRS.some((d) => walk(`${r}/${d}`)));
}

const WRAPPER =
  /(^|[;&|\n]\s*)(?:(?:timeout|nice|ionice|stdbuf|setsid)(?:\s+-{0,2}[\w.=-]*\d[\w.]*|\s+-\S+)*\s+)/g;
const INNER = /\b(?:eval|cmd(?:\.exe)?\s+\/{1,2}c)\s+(["'])([\s\S]*?)\1/gi;
const plain = (cmd) =>
  cmd
    .replace(INNER, "$2")
    .replace(/\bcmd(?:\.exe)?\s+\/{1,2}c\s+/gi, "")
    .replace(WRAPPER, "$1");

// A folder the shell fills in: a temporary or home folder is no project.
const ELSEWHERE =
  /^(?:~|\$\{?(?:env:)?(?:TMP|TEMP|TMPDIR|HOME|USERPROFILE)\b|%(?:TMP|TEMP|USERPROFILE)%)/i;

/** The refusal's text, or null. `cwd`: the folder the command runs in. `roots`: as spelled on disk, for
 * Linux finds no folder under a lower-cased path; compared in lower case (`own`, `whole`). */
function direct(command, cwd, roots, tool) {
  const cmd = plain(command);
  // The parsers skip a `$(…)` inside double quotes; the shell runs it. Not one in a document's text.
  const typed = tool === "Bash" ? stripHeredocs(cmd).stripped : cmd;
  for (const body of typed.includes('"') ? quotedSubs(typed).subs : []) {
    const inner = direct(body, cwd, roots, tool);
    if (inner) return inner;
  }
  const { edits, fills, trees, globs, dirLost } = shellWriteTargets(cmd, { bash: tool === "Bash" });
  const own = (root) => roots.map(fold).includes(root) || WORKTREE.test(root);
  const hits = (p) => {
    if (/[$%`]|^~/.test(p)) {
      if (!NAMED.test(p) || ELSEWHERE.test(p)) return false;
      const known = p.split(/[$%`]/)[0]; // `<copy>/.playdreams/hooks/$f`: the folder is known
      return !NAMED.test(known) || known.startsWith("~") || hits(known);
    }
    if (dirLost && NAMED.test(p) && !resolve(p).startsWith(p)) return true;
    const root = INSIDE.exec(fold(resolve(cwd, p)))?.[1];
    return root !== undefined && own(root);
  };
  const adopting = adopted(cmd, cwd);
  // The parser also names X as a folder, and `X/X.harness-new` in it: here X is the file itself.
  const inner = adopting.map((to) => `/${to.split("/").pop()}/${to.split("/").pop()}${SIDECAR}`);
  const asFolder = adopting.map((to) => `/${to}`);
  const lands = (p) => !spare(p, cwd) && hits(p) && !inner.some((x) => slash(p).endsWith(x));
  const whole = (p) => roots.some((root) => fold(resolve(cwd, p)) === `${fold(root)}/.playdreams`);
  let unreleased = false;
  const files = fills.filter((p) => {
    const at = adopting.findIndex((to) => slash(p) === to || slash(p).endsWith(`/${to}`));
    if (at < 0 || !hits(p)) return lands(p) || globHits(p, cwd, DIRS, false, globs);
    adopting.splice(at, 1); // one copy each
    if (isReleased(slash(resolve(cwd, p)))) return false;
    unreleased = true;
    return true;
  });
  if (unreleased && files.length === 1) return SIDECAR_REASON;
  const changed = [
    ...edits,
    ...codeWrites(cmd),
    ...dotnetChanges(cmd),
    ...unpackedPaths(cmd, cwd),
    ...formatted(cmd),
  ];
  return files.length ||
    findsHarness(cmd, cwd, roots) ||
    changed.some((p) => p && (lands(p) || whole(p))) ||
    trees.some((t) => lands(t.p) && !asFolder.some((x) => `/${slash(t.p)}`.endsWith(x)))
    ? ADOPTS.test(cmd)
      ? ADOPT_REASON
      : REASON
    : null;
}

/** Why this shell call may not run, or null. */
export function harnessFilesRefusal(payload) {
  const refusal = judge(payload);
  const typed = payload?.tool_input?.command;
  if (!refusal || typeof typed !== "string") return refusal;
  // `S=/tmp/x; cp a $S/.playdreams/hooks/a` is judged by the folder it names.
  const command = plainForm(typed, payload.tool_name === "PowerShell");
  if (command === typed) return refusal;
  return judge({ ...payload, tool_input: { ...payload.tool_input, command } }) && refusal;
}

function judge(payload) {
  const command = payload?.tool_input?.command;
  const cwd = payload?.cwd || process.cwd();
  const file = TOOLS.has(payload?.tool_name)
    ? (payload.tool_input?.file_path ?? payload.tool_input?.notebook_path)
    : null;
  if (typeof (command ?? file) !== "string" || !COULD_REACH.test(`${command ?? file} ${cwd}`))
    return null;
  const home = projectOf(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const here = projectOf(cwd);
  const session = here && !scratchCopy(here, home) ? here : home;
  if (!session || inHarnessDevRepo(session) || inContributorClone(session)) return null;
  const main = /^(.*?)\/\.worktrees\//.exec(session)?.[1];
  const roots = [session, ...(main ? [main] : [])];
  if (file) {
    const root = INSIDE.exec(fold(resolve(cwd, file)))?.[1];
    const own = root !== undefined && (roots.map(fold).includes(root) || WORKTREE.test(root));
    return own && !spare(file, cwd) ? TOOL_REASON : null;
  }
  if (copiesOut(command)) return null;
  const adopts = adoptsOnly(command);
  if (adopts) {
    const files = adopts.map((p) => sidecars(resolve(cwd, p)));
    if (files.some((f) => !f.length)) return ADOPT_REASON; // none there, or a folder with a wildcard
    return files.flat().every(isReleased) ? null : SIDECAR_REASON;
  }
  const found = direct(command, cwd, roots, payload.tool_name);
  if (found) return found;
  const inner = refusedForm((p) => {
    const reason = direct(p.tool_input.command, cwd, roots, p.tool_name);
    return { block: Boolean(reason), reason };
  }, payload);
  return inner?.reason ?? null;
}
