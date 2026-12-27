// Does a shell command write one of the tool-written records (feature-verify.json, release-verify.json,
// ui-baseline.json, ui-hash-cache.json, test-first/<ID>.json)? For art-record-guard.mjs, which owns the refusal.
//   - what the command writes, as shell-write-targets sees it, and what a program it cannot see into may
//     write (`curl -o`, `sponge`), also inside `bash -c`, a loop or a variable (shell-unwrap);
//   - else a record named beside a mutating verb. In a plain chain each part is judged alone:
//     `git checkout feature && cat <record>` only reads it.
// Pure, no fs.
import { isAbsolute, posix, resolve } from "node:path";
import { bashIoTargets } from "../../scripts/lib/bash-io-targets.mjs";
import { findsIn } from "../../scripts/lib/found-writes.mjs";
import { refusedForm } from "../../scripts/lib/shell-unwrap.mjs";
import { head, leaf, segments } from "../../scripts/lib/shell-write-args.mjs";
import { shellWriteTargets } from "../../scripts/lib/shell-write-targets.mjs";

const PROTECTED = [
  "feature-verify.json",
  "release-verify.json",
  "ui-baseline.json",
  "ui-hash-cache.json",
];
// The test records, one file for each feature: written by test-first.mjs alone.
const TESTS = "var/state/test-first";
const TEST_RECORD = /(?:^|\/)var\/state\/test-first(?:\/|$)/i;
export const PROTECTED_RE =
  /(?:^|[\\/"'\s=])(?:(?:feature-verify|release-verify|ui-baseline|ui-hash-cache)\.json|var[\\/]+state[\\/]+test-first(?![\w.-]))/i;
const MUTATING =
  /\b(?:cp|mv|rm|tee|truncate|dd|ln|install|sed\s+-i|perl|python[\d.]*|py|node|deno|bun|ruby|php|lua(?:jit)?|tsx|ts-node|copy-item|move-item|remove-item|rename-item|set-content|add-content|out-file|clear-content|new-item|copy|move|del|erase|ren|cpi|mi|ri|sc|ac|robocopy|xcopy|powershell|pwsh|iex|invoke-expression|(?:prettier|biome)\b[^|;&\n]*\s(?:--write|-\w*w\w*|--fix|--apply\S*|--unsafe)|yq\b[^|;&\n]*\s(?:-\w*i\w*|--in-?place)|git\s+(?:-\S+\s+)*grep\s[^|;&\n]*(?:-O\S*|--open-files\S*)|git\s+(?:-\S+\s+)*(?:checkout|restore|stash|reset|apply|mv|rm|switch))\b/i;
// Forms are read only for a command that could spell a record: `F=release; … > $F-verify.json`.
const COULD_NAME = /verif|test-first|ui-(?:baseline|hash)|\bfind\b|\bxargs\b/i;
const words = (s) => new Set(s.split(" "));
// In a chain with other verbs, the parts that may name a record: they read it, or only say its name.
const READS = words(
  "cat head tail jq wc less more diff cmp sha256sum md5sum get-content gc type test [ ls stat file grep rg git echo printf",
);
const LISTS = words("ls stat file grep rg git echo printf"); // saved, their output is a list of names
const FEEDS =
  /\b(?:xargs|parallel|foreach(?:-object)?|while|read|sh|bash|zsh|pwsh|powershell)\b|%/i;
const COPY = /^(?:cp|copy|copy-item|cpi)$/;
// `--output=<record>`, `git config -f <record> key value` (not `--get`, `--list`).
const NAMED_OUTPUT =
  /\s--output[=\s]\S*(?:(?:feature-verify|release-verify|ui-baseline|ui-hash-cache)\.json|state\/test-first\/)|\bgit\s+config\b(?![^|;&\n]*\s(?:--get\S*|--list|-l|get|list)\b)[^|;&\n]*\s(?:-f|--file)[=\s]/i;
const TEMP =
  /^["']?(?:~\/|\$\{?(?:TMP|TEMP|TMPDIR|HOME)\}?\/)(?!.*(?:\.\.|\$|\.playdreams))[^*?[~%,]*$/;
const COPY_OPTION = /^(?:-[fpvn]+|-force)$/i;

/** A record, or a temporary or lock file beside it. */
export const isProtectedPath = (p) => {
  const path = String(p).replaceAll("\\", "/");
  if (TEST_RECORD.test(posix.normalize(path))) return true;
  const base = path.split("/").pop().toLowerCase();
  return PROTECTED.some((n) => base === n || base.startsWith(`${n}.`));
};

/** A word as it can be read again: `cmd /c "echo x > y"` keeps its quotes. */
const quoted = (w) =>
  !/[\s;&|<>"']/.test(w) ? w : w.includes("'") ? `"${w.replaceAll('"', '\\"')}"` : `'${w}'`;

const STRING = /\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g;
/** Can something in the command hide a write from segments()? Text in single quotes cannot, nor `$?`,
 * nor brackets in double quotes; a substitution anywhere, or a quote left open, can. */
function hides(cmd) {
  if (/\$\(|`|<</.test(cmd)) return true;
  const code = cmd.replace(STRING, (s) =>
    s[0] === "'" ? "" : s[0] === '"' ? s.slice(1, -1).replace(/[(){}"']/g, "") : s,
  );
  return /[$(){}"']/.test(
    code.replaceAll("$?", "").replace(/\$\{?(?:TMP|TEMP|TMPDIR|HOME)\}?(?=\/)/g, ""),
  );
}

// Inline code, or the JSON printer, at the end of a pipe: it is given a record's content, not its name.
const INLINE = /^(?:-[cep]|--eval|--print)$/;
const COULD_REACH = /verif|ui-(?:baseline|hash)|\.playdreams|var[\\/]state/i;
function takesContent({ w, text }) {
  if (!/^(?:python[\d.]*|py|node)$/.test(leaf(w[0] ?? "")) || COULD_REACH.test(text)) return false;
  return INLINE.test(w[1] ?? "") || (w[1] === "-m" && w[2] === "json.tool");
}
const printsContent = ({ w }) => {
  const verb = leaf(w[0] ?? "");
  return READS.has(verb) && !LISTS.has(verb);
};

/** The parts of a chain, each { segs, text, fed }; null when something in it could hide a write. */
function chain(cmd) {
  if (hides(cmd)) return null;
  const parts = [];
  for (const seg of segments(cmd).segs) {
    const s = { w: head(seg.w), redirs: seg.redirs, text: seg.w.map(quoted).join(" ") };
    if (seg.pipeIn && parts.length) parts.at(-1).segs.push(s);
    else parts.push({ segs: [s] });
  }
  for (const p of parts) {
    const named = p.segs.filter((s) => PROTECTED_RE.test(s.text));
    const fed = (s, i) => i > 0 && named.every(printsContent) && takesContent(s);
    p.fed = p.segs.filter(fed).map((s) => s.text);
    p.text = p.segs
      .filter((s, i) => !fed(s, i))
      .map((s) => s.text)
      .join(" | ");
  }
  return parts;
}

/** `cp <record> /tmp/x`: a copy to a place outside every .playdreams. */
function copiesAway({ segs }, cwd, moved) {
  const [{ w }] = segs;
  if (segs.length > 1 || !COPY.test(leaf(w[0] ?? ""))) return false;
  const paths = w.slice(1).filter((v) => !COPY_OPTION.test(v));
  const to = paths.at(-1) ?? "";
  if (paths.length < 2 || paths.slice(0, -1).some((v) => /^-|[*?[~%,]/.test(v))) return false;
  if (TEMP.test(to)) return true;
  if (/^-|[*?[~%,]/.test(to)) return false;
  if (moved && !isAbsolute(to)) return false;
  return !/[\\/]\.playdreams(?:[\\/]|$)/i.test(resolve(cwd, to));
}

/** `tar czf /tmp/a.tgz <record>`, `zip a.zip <record>`: read into an archive that is no record. */
function archives({ segs }) {
  const [{ w, text }] = segs;
  const at = /^(?:tar\s+-?[zjJv]*c[zjJv]*f|zip(?:\s+-[rqj]+)*)\s+[^\s-]/.exec(text);
  if (segs.length > 1 || !at || /\s-/.test(text.slice(at[0].length))) return false;
  return !isProtectedPath(w[at[0].trim().split(/\s+/).length - 1]);
}

/** `cat <record> | tee /tmp/copy.json`: only a reader before it, and a place outside every .playdreams. */
function teesAway({ segs }, cwd, moved) {
  const [from, { w } = { w: [] }, ...more] = segs;
  if (more.length || leaf(w[0] ?? "") !== "tee" || w.length !== 2 || !printsContent(from))
    return false;
  return copiesAway({ segs: [{ w: ["cp", "record", w[1]] }] }, cwd, moved);
}

/** `yq .a <record>`, `prettier --check <record>`: they write only with an option MUTATING knows. */
const checks = ({ segs: [{ w }, ...more] }) =>
  !more.length &&
  /^(?:yq|prettier|biome)$/.test(
    leaf(w[/^(?:npx|pnpx|bunx)$/.test(leaf(w[0] ?? "")) ? 1 : 0] ?? ""),
  ) &&
  !MUTATING.test(w.join(" "));

/** `code <record>`, `bat <record>`: one path, no option. */
const opens = ({ segs: [{ w }, ...more] }) =>
  !more.length && w.length === 2 && /^(?:bat|code)$/.test(leaf(w[0])) && !w[1].startsWith("-");

function readsOnly({ segs }) {
  const verb = leaf(segs[0].w[0] ?? "");
  if (archives({ segs }) || opens({ segs }) || checks({ segs })) return true;
  return READS.has(verb) && !(LISTS.has(verb) && segs.some((s) => s.redirs.length));
}

/** The parts of a plain chain as texts, else the whole command: a rule that looks for two things
 * together (an interpreter and a record's name) must find both in one of them. */
export const partTexts = (cmd) => chain(cmd)?.flatMap((p) => [p.text, ...p.fed]) ?? [cmd];

/** The `$(…)` and backtick bodies inside double quotes, and the command without them. */
export function quotedSubs(cmd) {
  const subs = [];
  let rest = "";
  let inside = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    let end = i;
    if (c === "\\") end = i + 1;
    else if (c === '"') inside = !inside;
    else if (c === "'" && !inside) end = cmd.indexOf("'", i + 1);
    else if (inside && c === "`") end = cmd.indexOf("`", i + 1);
    else if (inside && cmd.startsWith("$(", i)) {
      end = i + 1;
      for (let depth = 1; depth && ++end < cmd.length; )
        depth += cmd[end] === "(" ? 1 : cmd[end] === ")" ? -1 : 0;
    }
    if (end < i) end = cmd.length;
    if (inside && end > i && c !== "\\") {
      subs.push(cmd.slice(c === "`" ? i + 1 : i + 2, end));
      rest += "_";
    } else rest += cmd.slice(i, end + 1);
    i = end;
  }
  return { subs, rest };
}

const NAMED =
  /(?:feature-verify|release-verify|ui-baseline|ui-hash-cache)\.json|state[\\/]+test-first(?![\w.-])/i;
/** Does a body inside double quotes name a record and do more than read it? The parsers skip that text. */
function subWrites(cmd, cwd) {
  return quotedSubs(cmd).subs.some((body) => {
    if (!NAMED.test(body)) return false;
    if (subWrites(body, cwd)) return true;
    const { rest } = quotedSubs(body);
    if (!NAMED.test(rest)) return false;
    if (direct(rest, cwd) || shellWriteTargets(rest).targets.some((t) => t !== "/dev/null"))
      return true;
    // PowerShell groups: `(Get-Content <record> | ConvertFrom-Json).Count`.
    const parts = chain(
      rest.replace(/(^|[^<>$\w])\(/g, "$1 ").replace(/\)(?=\s*(?:$|\.\w+$))/, " "),
    );
    return !parts || parts.some((p) => PROTECTED_RE.test(p.text) && !readsOnly(p));
  });
}

const MAY_WRITE = "this command gives a verify-state file to a program that may write it; the file";

/** The reason the command counts as a write of a record, or null. */
function direct(cmd, cwd) {
  if (findsIn(cmd, cwd, "var/state", PROTECTED)) return MAY_WRITE;
  if (findsIn(cmd, cwd, TESTS, null)) return `${MAY_WRITE} in ${TESTS}`;
  const parts = chain(cmd);
  // `eval 'curl -o …'`, `cmd /c "…"`: the text is a command of its own.
  for (const { w } of parts?.flatMap((p) => p.segs) ?? []) {
    if (!/^(?:eval|cmd)$/.test(leaf(w[0] ?? ""))) continue;
    const inner = direct(
      w
        .slice(1)
        .filter((v) => !/^\/{1,2}\w$/.test(v))
        .join(" "),
      cwd,
    );
    if (inner) return inner;
  }
  const moved = parts?.some(({ segs }) =>
    /^(?:cd|pushd|popd|chdir|sl|set-location)$/.test(leaf(segs[0].w[0] ?? "")),
  );
  const away = (parts ?? []).filter((p) => copiesAway(p, cwd, moved) || teesAway(p, cwd, moved));
  const elsewhere = new Set(away.flatMap((p) => shellWriteTargets(p.text).targets));
  const here = (p) =>
    !/[$%`]|^~/.test(p) && TEST_RECORD.test(resolve(cwd, p).replaceAll("\\", "/"));
  const hit = (p) => (isProtectedPath(p) || here(p)) && !elsewhere.has(p);
  const io = shellWriteTargets(cmd);
  const dots = /verify\\\./.test(cmd) ? shellWriteTargets(cmd.replaceAll("\\.", ".")).targets : []; // bash drops the backslash
  const target = [...bashIoTargets(cmd).writeTargets, ...io.targets, ...dots].find(hit);
  if (target) return target;
  // What is piped into a program is its input, not a file it writes, unless it takes names.
  const single =
    parts && !parts.some((p) => FEEDS.test(p.text))
      ? parts
          .filter((p) => !archives(p) && !opens(p) && !checks(p))
          .flatMap((p) => p.segs.map((s) => s.text))
      : [cmd];
  if (single.some((c) => shellWriteTargets(c).suspects.some(hit))) return MAY_WRITE;
  if (subWrites(cmd, cwd)) return MAY_WRITE;
  if (PROTECTED_RE.test(cmd) && NAMED_OUTPUT.test(cmd)) return MAY_WRITE;
  if (!PROTECTED_RE.test(cmd) || !MUTATING.test(cmd)) return null;
  const bad = (p) =>
    PROTECTED_RE.test(p.text) &&
    !away.includes(p) &&
    (MUTATING.test(p.text) || (parts.length > 1 && !readsOnly(p)));
  return !parts || parts.some(bad)
    ? "this command names a verify-state file with a mutating verb or interpreter; the file"
    : null;
}

/** direct() for the command and for every other reading of it. */
export function recordWrite(payload, cwd) {
  const { command } = payload.tool_input;
  const found = direct(command, cwd);
  if (found || payload.unwrapped || !COULD_NAME.test(command)) return found;
  const inner = refusedForm((p) => {
    const what = direct(p.tool_input.command, cwd);
    return { block: Boolean(what), what };
  }, payload);
  return inner?.what ?? null;
}

const HEREDOC =
  /^([^\n]*)<<-?\s*(["'\\]?)([\w.-]+)["']?([^\n]*)\n([\s\S]*?)\n\t*\3[ \t]*(?=\n|$)/gm;
const QUOTED = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g;
const HERE_STRING = /@(["'])\r?\n([\s\S]*?)\n\1@/g;
const CHAIN = /;|&&|\|\|/;
const SAYS = /^(?:echo|printf|write-output|set-content|sc|add-content|ac)$/;

/** Texts a command types out and saves, each { text, files }: a heredoc, an echo, a PowerShell string. */
export function savedTexts(command, tool = "Bash") {
  if (!COULD_NAME.test(command)) return [];
  const out = [];
  const rest = command.replace(HEREDOC, (_all, before, _q, _word, after, body) => {
    const own = `${before.split(CHAIN).at(-1)} ${after.split(CHAIN)[0]}`; // the command it is fed to
    out.push({ text: body, files: shellWriteTargets(own).targets });
    return "";
  });
  if (tool === "PowerShell") {
    const here = [...rest.matchAll(HERE_STRING)].map((m) => m[2]);
    const text = [...here, ...(rest.match(QUOTED) ?? [])].filter((s) => /\s/.test(s)).join("\n");
    out.push({ text, files: shellWriteTargets(rest).targets });
    return out;
  }
  const said = segments(rest).segs.filter((s) => SAYS.test(leaf(head(s.w)[0] ?? "")));
  const text = said.flatMap((s) => s.w).join("\n");
  if (text) out.push({ text, files: shellWriteTargets(rest).targets });
  return out;
}
