// The commands hidden inside a command, for the guards to judge as if they had been typed plainly:
//   - a script handed to a shell: `bash -c '…'`, `bash <<EOF`, `bash <<< '…'`, `cat <<EOF | bash`,
//     `echo '…' | bash`, and a heredoc written to a file that the same command then runs;
//   - the same command with its literal variables filled in: `F=x; echo > $F`, `$p = "x"; … $p`, and
//     with the last word of the command before it for `$_`, `!$` and PowerShell's `$$` / `$^`;
//   - text the command stores and may then run without naming it: a Makefile and `make`, an index.js
//     and `node .`, a commit message read back through `git log`.
// Over a limit (guard-limits.mjs) it throws GuardLimit, and the guard refuses.
// These readings only ever ADD a refusal. A value or script built at runtime is not seen (the
// guards' name match stays the backstop there). Pure, no spawn, no fs.
import { GuardLimit, MAX_EXPANDED, MAX_FORMS, MAX_MS } from "./guard-limits.mjs";
import { stripHeredocs } from "./shell-lex.mjs";

const SHELL = String.raw`(?:[\w./\\-]*[\\/])?(?:bash|sh|zsh|dash|ksh)(?:\.exe)?`;
const PWSH = String.raw`(?:[\w./\\-]*[\\/])?(?:pwsh|powershell)(?:\.exe)?`;
const START = String.raw`(?:^|[;&|(\n{]|\b(?:do|then|else|sudo|exec|env|nohup|time)\s)\s*`;
const QUOTED = String.raw`(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')`;
const INLINE = new RegExp(
  `${START}(?:${SHELL}|(${PWSH}))\\s[^;&|\\n]*?-(?:[a-z]*c|command)\\s+${QUOTED}`,
  "gi",
);
const HERE_STRING = new RegExp(`${START}${SHELL}\\b[^;&|\\n<]*<<<\\s*${QUOTED}`, "gi");
const ECHOED = new RegExp(
  `\\b(?:echo|printf)\\s+(?:-\\w+\\s+)*${QUOTED}\\s*\\|\\s*${SHELL}(?=\\s*(?:$|[;&|\\n]|-))`,
  "gi",
);
const FED = new RegExp(
  `(?:${START}${SHELL}\\b[^\\n]*<<|<<[^\\n]*\\|\\s*(?:sudo\\s+)?${SHELL}(?:\\s|$))`,
  "i",
);
// Where the text after a stored one runs something by its path or through a shell. A redirect's file and
// the operands of a command that only prints or lists are not run: `echo x >> /c/notes/M.md`.
const RUNS_SHELL = new RegExp(
  `(?:${START}(?:source|\\.)\\s|(?:^|[\\s;&|({])${SHELL}(?=[\\s<;&|)]|$)|(?:^|[\\s;&|])\\.?/)`,
  "i",
);
// `git commit -F /tmp/msg`: git reads that file as text. Only that one plain path is left out; the same
// file anywhere else in the command still counts.
const MESSAGE_FILE = new RegExp(
  `(${START}git\\s+commit\\s+(?:(?:-[aqs]+|--amend)\\s+)*(?:-[aqs]*F|--file)[\\s=])\\s*[\\w./:-]+(?=\\s|$|[;&|])`,
  "g",
);
// What may follow a stored text without running it. Anything else might (make, node ., npm test).
const QUIET =
  /^(?:cd|ls|echo|printf|cat|head|tail|wc|grep|rg|mkdir|true|chmod|git\s+(?:add|commit|status|diff|push|log|show))\b(?![^\n]*(?:\$\(|`))/;
const quietOnly = (text) =>
  text
    .split(/&&|\|\||[;|&\n]/)
    .map((s) => s.trim())
    .every((s) => !s || QUIET.test(s));
/** The text without the parts that only print or list, and without the files of its redirects. */
const loud = (text) =>
  text
    .split(/(&&|\|\||[;|&\n])/)
    .map((s) => (QUIET.test(s.trim()) ? "" : s.replace(/>>?\s*[^\s;&|<>]+/g, "")))
    .join("");
const runsShell = (text) => RUNS_SHELL.test(loud(text));
const STORED_ECHO = new RegExp(
  `\\b(?:echo|printf)\\s+(?:-\\w+\\s+)*${QUOTED}\\s*(?:>>?|\\|\\s*tee(?:\\s+-a)?)\\s*([^\\s;&|<>]+)`,
  "gi",
);
const MESSAGE = new RegExp(`\\bgit\\b[^;&|\\n]*?\\s(?:-[a-z]*m|--message)[\\s=]*${QUOTED}`, "gi");
const READ_BACK = new RegExp(
  `\\$\\(|\`|<\\(|\\beval\\b|\\bsource\\b|\\|\\s*(?:\\w+\\s+)*(?:${SHELL}|xargs|node|python3?)(?![\\w-])`,
  "i",
);
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py)$/i; // read as that language (storedForms), never as shell lines
const DOCUMENT = /\.(?:md|markdown|rst)$/i;

/** A stored text as whatever may run it reads it: shell lines, JavaScript, Python, JSON strings. */
function storedForms(file, body) {
  const feed = (cmd) => `${cmd} - <<'PD_STORED'\n${body}\nPD_STORED`;
  if (/\.[cm]?[jt]sx?$/i.test(file)) return [feed("node")];
  if (/\.py$/i.test(file)) return [feed("python")];
  if (/\.json$/i.test(file))
    return [[...body.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => m[1]).join("\n")];
  return [body];
}

const scriptText = (dq, sq) => (dq !== undefined ? dq.replace(/\\(["\\$`])/g, "$1") : (sq ?? ""));

/** The scripts a bash command hands to a shell, each with the `cd`s before it. */
function scripts(cmd) {
  const out = [];
  const add = (at, command, tool = "Bash") => {
    const cds = [...cmd.slice(0, at).matchAll(/(?:^|[;&|(\n])\s*(cd\s+[^\s;&|()]+)/g)];
    out.push({ tool, command: [...cds.map((m) => m[1]), command].join("\n") });
  };
  for (const m of cmd.matchAll(INLINE))
    add(m.index, scriptText(m[2], m[3]), m[1] ? "PowerShell" : "Bash");
  for (const re of [HERE_STRING, ECHOED])
    for (const m of cmd.matchAll(re)) add(m.index, scriptText(m[1], m[2]));
  const lines = cmd.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("<<")) continue;
    const [body] = stripHeredocs(lines.slice(i).join("\n")).bodies;
    if (body === undefined) continue;
    const at = lines.slice(0, i).join("\n").length + 1;
    const after = lines.slice(i + 2 + body.split("\n").length).join("\n");
    const files = [...lines[i].matchAll(/(?:>>?|\btee(?:\s+-a)?)\s*["']?([^\s"';&|<>]+)/g)].map(
      (m) => m[1].split(/[\\/]/).pop(),
    );
    const runs = runsShell(after.replace(MESSAGE_FILE, "$1_"));
    if (FED.test(lines[i]) || (runs && files.some((f) => after.includes(f) && !CODE_FILE.test(f))))
      add(i ? at : 0, body);
    // The rest of the introducing line counts too: `cat > Makefile <<E && make`.
    const rest = `${lines[i].slice(lines[i].indexOf("<<")).replace(/^<<-?\s*\S+/, "")}\n${after}`;
    if (!quietOnly(rest))
      for (const name of files.filter((f) => !DOCUMENT.test(f)))
        for (const f of storedForms(name, body)) add(i ? at : 0, f);
    i += body.split("\n").length;
  }
  for (const m of cmd.matchAll(STORED_ECHO)) {
    const rest = cmd.slice(m.index + m[0].length);
    const name = m[3].replace(/["']/g, "").split(/[\\/]/).pop();
    const used = loud(rest).includes(name) || runsShell(rest) || READ_BACK.test(rest);
    const document = DOCUMENT.test(name) && !used;
    if (!quietOnly(rest) && !document)
      for (const f of storedForms(m[3], scriptText(m[1], m[2]))) add(m.index, f);
  }
  for (const m of cmd.matchAll(MESSAGE))
    if (READ_BACK.test(cmd.slice(m.index + m[0].length))) add(m.index, scriptText(m[1], m[2]));
  return out;
}

const BASH_SET =
  /(^|[;&|\n({]\s*|\b(?:do|then|else)\s+)(?:(?:export|readonly|local|declare|typeset)\s+(?:-\w+\s+)*)?([A-Za-z_]\w*)=(?:"([^"`]*)"|'([^']*)'|([^\s;&|"'`()<>]*))(?=\s*(?:[;&|\n)]|$))/g;
const PS_SET =
  /(^|[;\n{(|]\s*)\$(\w+)\s*=\s*(?:"([^"`]*)"|'([^']*)'|Join-Path\s+["']?([^\s"';]+)["']?\s+["']?([^\s"';]+)["']?)(?=\s*(?:[;\n|})]|$))/gi;

/** The command with its literal variables filled in, or null when it sets none that it uses. */
export function fillVariables(cmd, ps = false) {
  let out = cmd;
  let from = 0;
  let changed = false;
  for (;;) {
    const re = new RegExp(ps ? PS_SET : BASH_SET);
    re.lastIndex = from;
    const m = re.exec(out);
    if (!m) break;
    const joined = ps && m[5] !== undefined ? `${m[5]}/${m[6]}` : m[5];
    const value = m[3] ?? m[4] ?? joined ?? "";
    from = m.index + m[0].length;
    if (/\$\(/.test(value)) continue;
    const use = new RegExp(`\\$\\{${m[2]}\\}|\\$${m[2]}(?!\\w)`, ps ? "gi" : "g");
    const tail = out.slice(from);
    // Sized before it is built: doubling a value a few times over would fill the memory.
    const uses = tail.match(use)?.length ?? 0;
    if (tail.length + uses * value.length > cmd.length + MAX_EXPANDED) throw new GuardLimit();
    const rest = tail.replace(use, () => value);
    if (rest !== out.slice(from)) changed = true;
    out = out.slice(0, from) + rest;
  }
  return changed ? out : null;
}

const LAST_WORD = /(?:\$_(?!\w)|\$\{_\}|!\$|!!:\$)/;
/** `ls X; cat $_` as `ls X; cat X`: `$_` is the last word of the command before it. */
export function fillLastWord(cmd, ps = false) {
  const re = ps ? /\$[$^]/ : LAST_WORD;
  if (!re.test(cmd)) return null;
  let last = "";
  let before = ""; // what `last` was when this pipeline began: every stage sees that one
  let grown = 0;
  return cmd
    .split(/(&&|\|\||[;|&\n])/)
    .map((piece, i) => {
      if (i % 2) {
        if (piece !== "|") before = last;
        return piece;
      }
      const out = piece.replace(new RegExp(re, "g"), () => {
        grown += before.length;
        if (grown > MAX_EXPANDED) throw new GuardLimit();
        return before;
      });
      const words = out
        .trim()
        .split(/\s+/)
        .filter((w) => w && !/^(?:do|done|then|fi|\d?>.*)$/.test(w));
      if (words.length) last = words.at(-1);
      return out;
    })
    .join("");
}

/** `"a\" b"; cat x` with `\"` as a plain character: a parser that ends the string there loses what follows. */
const plainQuotes = (cmd) => {
  const out = cmd.includes('\\"') ? cmd.replace(/\\["\\]/g, "_") : cmd;
  return out === cmd ? null : out;
};

const LOOP = /\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n$`()<>]+)[;\n]/g;
/** `for f in A B; do X "$f"; done` with the words in place of `$f`, or null without such a loop. */
export function fillLoops(cmd) {
  let out = cmd;
  for (const [, name, list] of cmd.matchAll(LOOP)) {
    const use = new RegExp(`"\\$\\{?${name}\\}?"|\\$\\{${name}\\}|\\$${name}(?!\\w)`, "g");
    const uses = out.match(use)?.length ?? 0;
    if (out.length + uses * list.length > cmd.length + MAX_EXPANDED) throw new GuardLimit();
    out = out.replace(use, () => list.trim());
  }
  return out === cmd ? null : out;
}

const BRACES = /(?<=^|[\s;&|(])([^\s;&|(){}'"$`]*)\{([^{}\n]*,[^{}\n]*)\}([^\s;&|(){}'"$`]*)/g;
/** `grep {x,.env}` as `grep x .env`, or null without a brace list. */
export function fillBraces(cmd) {
  let grown = 0;
  const out = cmd.replace(BRACES, (_all, before, list, after) => {
    const parts = list.match(/(?:"[^"]*"|'[^']*'|[^,"'])+|(?<=^|,)(?=,|$)/g) ?? [];
    grown += parts.length * (before.length + after.length + 1);
    if (grown > MAX_EXPANDED) throw new GuardLimit();
    return parts.map((p) => before + p + after).join(" ");
  });
  return out === cmd ? null : out;
}

const GLOB_PATTERN =
  /((?:^|[\s;&|(])(?:[ef]?grep|rg)(?:\s+-[\w-]+)*\s+)(\.[\w.]*[*?[][^\s;&|<>"'()]*)/g;
/** `grep .*` without quotes: bash puts the file names there, so all but the first are read. */
const fillPattern = (cmd) => {
  const out = cmd.replace(GLOB_PATTERN, "$1x $2");
  return out === cmd ? null : out;
};

const OPENS = /<<(-?)[ \t]*((?:"[^"\n]*"|'[^'\n]*'|\\[^\n]|[^\s;&|<>()"'\\])+)/;
/**
 * The command without its heredoc bodies, ended where bash ends them: a delimiter may hold any
 * character (`<<E-q`), and without quotes a line may continue on the next (`EO\` + `F`). null: the
 * plain kind, which every reader here already knows.
 */
export function dropHeredocs(cmd) {
  const lines = cmd.split("\n");
  const out = [];
  let odd = false;
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = lines[i].includes("<<<") ? null : OPENS.exec(lines[i]);
    if (!m) continue;
    const word = m[2].replace(/\\(.)|["']/g, "$1");
    const literal = word !== m[2];
    if (!/^\w+$/.test(word)) odd = true;
    for (i++; i < lines.length; i++) {
      let line = lines[i];
      while (!literal && /(?:^|[^\\])(?:\\\\)*\\$/.test(line) && i + 1 < lines.length) {
        line = line.slice(0, -1) + lines[++i];
        odd = true;
      }
      if ((m[1] ? line.replace(/^\t+/, "") : line) === word) break;
    }
  }
  return odd ? out.join("\n").replace(new RegExp(OPENS, "g"), "") : null;
}

/** Every other reading of a Bash / PowerShell command: [{ tool, command }], nested ones included. */
export function commandForms(command, tool = "Bash") {
  const seen = new Set([command]);
  const queue = [{ tool, command: String(command) }];
  const out = [];
  const until = Date.now() + MAX_MS;
  while (queue.length) {
    const at = queue.shift();
    const ps = at.tool === "PowerShell";
    const same = [
      fillVariables(at.command, ps),
      fillLastWord(at.command, ps),
      ps ? null : fillLoops(at.command),
      ps ? null : plainQuotes(at.command),
      ps ? null : fillBraces(at.command),
      ps ? null : dropHeredocs(at.command),
      ps ? null : fillPattern(at.command),
    ].filter(Boolean);
    const next = [...same.map((command) => ({ tool: at.tool, command })), ...scripts(at.command)];
    for (const f of next) {
      if (!f.command.trim() || seen.has(f.command)) continue;
      if (out.length >= MAX_FORMS || Date.now() > until) throw new GuardLimit();
      seen.add(f.command);
      out.push(f);
      queue.push(f);
    }
  }
  return out;
}

/** The first refusal `decide` gives to another reading of a shell call, else a notice, or null. */
export function refusedForm(decide, payload) {
  let noted = null;
  const until = Date.now() + MAX_MS;
  for (const { tool, command } of commandForms(payload.tool_input.command, payload.tool_name)) {
    if (Date.now() > until) throw new GuardLimit();
    const d = decide({ ...payload, tool_name: tool, tool_input: { command }, unwrapped: true });
    if (d.block) return d;
    if (d.notice) noted ??= d;
  }
  return noted;
}
