// The few commands that may NAME a guarded file or setting. The guards refuse on names wherever a
// command is not fully understood; this lists the shapes that are, and a refusal is lifted only when
// the WHOLE command is one of them. One part that is not (`$_`, a substitution, a pipe into a
// program, `make`, `npm run`, an unknown option) and the refusal stands.
// harmlessText(cmd) -> null, or the command with its mere text cut out (a commit message, the body of
// a .md document, a search pattern, an excluded name). The guard then judges what is left as usual, so
// a name anywhere else is still refused. A shape needs its lines in guard-allowed-testkit.mjs.

import { CI_READS, CONFIG_READ, PS_SHAPES } from "./harmless-lines.mjs";
import { adoptsOnly, copiesOut } from "./harness-copy-shapes.mjs";
import { refusalText } from "./refusal-text.mjs";
import { plainForm } from "./shell-plain-form.mjs";
import { spans } from "./shell-spans.mjs";
import { readsEnv } from "./shell-write-args.mjs";

const MAX_LENGTH = 20_000;
// `for f in A B; do READER … "$f"; done` is `READER … A B`. A lower-case name: PATH and IFS mean something.
const LOOP =
  /^for ([a-z]\w*) in ([\w./*?[\]@+ -]+); do ((?:wc|head|tail|cat|ls|du|stat|grep|node --check)\b[^;&|<>$`()\n]*) (?:"\$\1"|\$\1); done$/;

const FILTER_ARGS = {
  head: /^-?(?:[nc]?\d+|[nc])$/,
  tail: /^-?(?:[nc]?\d+|[nc])$/,
  wc: /^-[lwc]+$/,
  sort: /^-[nruhV]+$/,
  uniq: /^-[cdu]$/,
};
const NAMERS = new Set(["ls", "du", "stat"]); // names, sizes and dates, never contents
const DIGESTS = /^(?:md5sum|sha1sum|sha256sum|sha512sum)$/;
const GREPS = new Set(["grep", "egrep", "fgrep", "rg"]);
const GREP_FLAG =
  /^(?:-[rRnicloLHhwxEFPqsa]+|-[ABCm]\d+|--(?:include|exclude|exclude-dir|color)=[\w.*/-]+)$/;
const FILTER_FLAG = /^--(?:include|exclude|exclude-dir)=/;
const LOADED = // notes an agent loads by itself
  /^(?:claude|agents|gemini|skill|memory)(?:\.\w+)?\.md$/i;
const FIND_TEST = /^-(?:name|iname|path|type|maxdepth|mindepth)$/;

const v = (w) => w?.v ?? "";
const cut = (w, by = "_") => ({ s: w.s, e: w.e, by });

/** Words bash passes on as typed. A `*` may stand for file names only where files are named anyway. */
const fixed = (words) => words.every((w) => w.plain && !w.glob);
const files = (words) => words.every((w) => w.plain && (!w.glob || /^[\w.]/.test(v(w))));

/** A search: its pattern is cut, the files it reads stay. null: an option not listed. */
function search(args) {
  const cuts = [];
  let given = false;
  let i = 0;
  for (; i < args.length && v(args[i]).startsWith("-"); i++) {
    if (v(args[i]) === "-e") {
      if (!args[++i]) return null;
      cuts.push(cut(args[i]));
      given = true;
    } else if (!GREP_FLAG.test(v(args[i]))) return null;
  }
  if (!given) {
    if (!args[i]) return null;
    cuts.push(cut(args[i++]));
  }
  const rest = args.slice(i);
  const flag = (w) => v(w).startsWith("-");
  const typed = args.slice(0, i).concat(rest.filter(flag));
  if (!fixed(typed.filter((w) => !FILTER_FLAG.test(v(w))))) return null;
  return files(rest) && rest.every((w) => !flag(w) || GREP_FLAG.test(v(w))) ? cuts : null;
}

function commit(args, seg) {
  const cuts = [];
  for (let i = 0; i < args.length; i++) {
    const a = v(args[i]);
    if (a === "--") return cuts; // paths follow; they stay in the text
    if (/^(?:-m|-am|--message)$/.test(a)) {
      if (!args[++i]) return null;
      cuts.push(cut(args[i]));
    } else if (a.startsWith("--message=")) cuts.push(cut(args[i], "-m_"));
    else if (a === "-F" && v(args[i + 1]) === "-" && seg.heredoc) {
      cuts.push({ s: seg.heredoc.s, e: seg.heredoc.e, by: "" });
      i++;
    } else if (!/^(?:-a|-q|-s|--quiet|--signoff|--allow-empty|--amend)$/.test(a)) return null;
  }
  return cuts;
}

function git(args, seg) {
  const [sub, ...rest] = args;
  const all = (re) => (rest.every((w) => re.test(v(w))) ? [] : null);
  if (v(sub) === "commit") return commit(rest, seg);
  if (seg.heredoc) return null;
  if (v(sub) === "grep") return search(rest);
  if (v(sub) === "status") return all(/^(?:-s|-sb|--short)$/);
  if (v(sub) === "add") return all(/^(?:-A|-u|--all|--|[^-].*)$/s);
  if (v(sub) === "push") return all(/^(?:-u|[\w][\w./-]*)$/);
  return null;
}

/** `cat > FILE.md <<'EOF'` or `tee FILE.md <<'EOF'`: a document no program picks up by itself. */
function document(verb, args, seg) {
  if (!seg.heredoc || seg.pipeIn || seg.pipeOut) return null;
  const targets = [...args, ...seg.redirs.map((r) => (r.op[0] === ">" ? r.word : null))];
  if (targets.length !== 1 || !targets[0] || (verb === "tee") !== (args.length === 1)) return null;
  const parts = v(targets[0]).split("/");
  if (LOADED.test(parts.at(-1))) return null;
  if (!/^[\w./-]+\.md$/i.test(v(targets[0])) || parts.some((p) => /^\.(?!\.?$)/.test(p)))
    return null;
  return [{ s: seg.heredoc.s, e: seg.heredoc.e, by: "" }];
}

function find(args) {
  const at = args.findIndex((w) => v(w) === "-exec");
  const tests = at < 0 ? args : args.slice(0, at);
  let i = 0;
  while (tests[i] && !v(tests[i]).startsWith("-")) i++;
  for (; i < tests.length; i++) {
    if (v(tests[i]) === "-not") continue;
    if (!FIND_TEST.test(v(tests[i])) || !tests[++i]) return null;
  }
  if (at < 0) return [];
  // `-exec grep -l PATTERN {} \;`: prints the names of the files that match.
  const run = args.slice(at + 1).map(v);
  const ok =
    run.length === 5 &&
    run[0] === "grep" &&
    /^-[lic]*[lc][lic]*$/.test(run[1]) &&
    !run[2].startsWith("-") &&
    run[3] === "{}" &&
    /^[;+]$/.test(run[4]);
  return ok ? [{ s: args[at].s, e: args.at(-1).e, by: "" }] : null;
}

/** Values of rsync's --exclude and of zip's -x, which are left out and not read. */
function leftOut(verb, args) {
  const cuts = [];
  if (verb === "zip") {
    const at = args.findIndex((w) => v(w) === "-x");
    if (!/^-[rq0-9]+$/.test(v(args[0])) || at < 3 || at === args.length - 1) return null;
    if (args.slice(1).some((w, i) => i + 1 !== at && v(w).startsWith("-"))) return null;
    return [{ s: args[at].s, e: args.at(-1).e, by: "" }];
  }
  let paths = 0;
  for (let i = 0; i < args.length; i++) {
    const a = v(args[i]);
    if (a === "--exclude" && args[i + 1]) {
      cuts.push({ s: args[i].s, e: args[i + 1].e, by: "" });
      i++;
    } else if (a.startsWith("--exclude=")) cuts.push(cut(args[i], ""));
    else if (!a.startsWith("-")) paths++;
    else if (!/^-[avrhzn]+$/.test(a)) return null;
  }
  return cuts.length && paths > 1 ? cuts : null;
}

function ghApi(args) {
  if (v(args[0]) !== "api" || !/^[\w./?=&-]+$/.test(v(args[1]))) return null;
  const cuts = [cut(args[1], v(args[1]).replace(/\?.*$/, ""))];
  for (let i = 2; i < args.length; i++) {
    if (v(args[i]) === "--jq" && args[i + 1] && !readsEnv(v(args[i + 1])))
      cuts.push(cut(args[++i]));
    else if (v(args[i]) !== "--paginate") return null;
  }
  return cuts;
}

/** What one part may hold, as the pieces to cut; null when it is not a listed shape. */
function part(seg, before) {
  if (!seg.words.concat(seg.redirs.map((r) => r.word)).every((w) => w.plain)) return null;
  const verb = v(seg.words[0]);
  const args = seg.words.slice(1);
  if (verb === "cat" || verb === "tee") return document(verb, args, seg);
  const listed = NAMERS.has(verb) || DIGESTS.test(verb) || verb === "node" || GREPS.has(verb);
  if (listed || (verb === "git" && v(args[0]) === "grep") ? !files(args) : !fixed(args))
    return null;
  const isCommit = verb === "git" && v(args[0]) === "commit";
  if (seg.heredoc && !isCommit) return null;
  if (seg.pipeIn) {
    // Only a counter or a filter with no file of its own may read a pipe.
    if (seg.redirs.length) return null;
    if (verb === "xargs")
      return before.lists && args.map(v).join(" ") === "wc -l" ? [cut(seg.words[0], "")] : null;
    if (Object.hasOwn(FILTER_ARGS, verb))
      return args.every((w) => FILTER_ARGS[verb].test(v(w))) ? [] : null;
    return verb === "grep" && args.length === 1 && !v(args[0]).startsWith("-")
      ? [cut(args[0])]
      : null;
  }
  if (DIGESTS.test(verb)) {
    const to = seg.redirs[0];
    if (seg.redirs.length !== 1 || to.op !== ">" || !/^\/tmp\/[\w-]+\.\w+$/.test(v(to.word)))
      return null;
    // Judged as `wc FILES`: a figure per file, kept out of the project.
    if (!args.length || args.some((w) => v(w).startsWith("-"))) return null;
    return [cut(seg.words[0], "wc"), cut(to.word, "/dev/null")];
  }
  if (seg.redirs.some((r) => v(r.word) !== "/dev/null")) return null;
  if (NAMERS.has(verb)) {
    if (args.some((w) => /^-/.test(v(w)) && !/^-[A-Za-z0-9]+$/.test(v(w)))) return null;
    return args.filter((w) => !v(w).startsWith("-")).map((w) => cut(w));
  }
  if (GREPS.has(verb)) return search(args);
  if (verb === "git") return git(args, seg);
  if (verb === "find") return find(args);
  if (verb === "rsync" || verb === "zip") return leftOut(verb, args);
  if (verb === "gh") return ghApi(args);
  if (verb === "node") {
    const named = args.slice(1);
    const plain =
      named.length && named.every((w) => /^[\w./*?-]+\.[cm]?js$/.test(v(w)) && /^[\w.]/.test(v(w)));
    return v(args[0]) === "--check" && plain ? named.map((w) => cut(w)) : null; // parses, runs nothing
  }
  if (verb === "echo") return [];
  if (verb === "cd" || verb === "mkdir")
    return args.length && args.every((w) => /^(?:-p|[\w./][\w./-]*)$/.test(v(w))) ? [] : null;
  return null;
}

export function harmlessText(command, { ps = false } = {}) {
  let cmd = String(command).replace(/^[ \t\n]+|[ \t\n]+$/g, "");
  if (cmd.length > MAX_LENGTH) return null;
  if (ps) return PS_SHAPES.some((re) => re.test(cmd)) ? "" : null;
  if (CONFIG_READ.test(cmd) || CI_READS.some((re) => re.test(cmd))) return "";
  if (adoptsOnly(cmd) || copiesOut(cmd)) return ""; // harness-files.mjs judges the files
  const loop = LOOP.exec(cmd);
  if (loop) {
    if (loop[2].split(" ").some((w) => /^[-*?[]/.test(w))) return null; // could expand to an option
    cmd = `${loop[3]} ${loop[2]}`;
  }
  const segs = spans(cmd);
  if (!segs?.length) return null;
  const cuts = [];
  let before = {};
  for (const seg of segs) {
    const got = part(seg, before);
    if (!got) {
      // A loop over a plain reader is judged as that reader, even one that has no shape of its own.
      return loop && segs.length === 1 && files(seg.words) ? cmd : null;
    }
    cuts.push(...got);
    const flags = seg.words.slice(1).map(v);
    const verb = v(seg.words[0]);
    before = {
      lists:
        (GREPS.has(verb) && flags.some((f) => /^-[A-Za-z]*l/.test(f))) ||
        (verb === "find" && !flags.includes("-exec")),
    };
  }
  let out = cmd;
  for (const c of cuts.sort((a, b) => b.s - a.s)) out = out.slice(0, c.s) + c.by + out.slice(c.e);
  return out;
}

const input = (payload, text, typed) => ({
  ...payload,
  tool_input: { ...payload.tool_input, command: text },
  ...(typed ? { cleared: typed } : {}),
});

/**
 * A shell verdict, lifted when the whole command is harmless and what is left of it passes too.
 * `judge(payload)` is the guard's own decision; `cleared` holds the command as typed.
 * `reads(command, { ps })`: lifts a refusal that is not `held(d)` for a command that only reads.
 */
export function judgeShapes(judge, payload, { reads, held, plain = Boolean(reads) } = {}) {
  const d = judge(payload);
  if (!d.block || d.limit || d.code === "error") return d;
  const command = payload?.tool_input?.command;
  if (typeof command !== "string") return d;
  if (payload.tool_name !== "Bash" && payload.tool_name !== "PowerShell") return d;
  const passes = (c) => {
    const [alone, rest] = [input(payload, c), harmlessText(c)];
    return (
      !judge(alone).block || (rest !== null && (!rest || !judge(input(payload, rest, c)).block))
    );
  };
  let text = null;
  try {
    const cwd = payload.cwd || process.env.HARNESS_PROJECT_DIR || process.cwd();
    if (!held?.(d) && reads?.(command, { ps: payload.tool_name === "PowerShell", cwd }))
      return { block: false };
    text = harmlessText(command, { ps: payload.tool_name === "PowerShell" });
    if (text === null && plain && !held?.(d)) {
      // A path in a variable or a loop is known once it is filled in.
      const filled = plainForm(command, payload.tool_name === "PowerShell");
      if (filled !== command && !judge(input(payload, filled)).block) return { block: false };
    }
  } catch {
    return d;
  }
  if (text === null)
    return payload.tool_name === "Bash" ? { ...d, reason: refusalText(d, command, passes) } : d;
  if (text === "") return { block: false };
  return judge(input(payload, text, command));
}
