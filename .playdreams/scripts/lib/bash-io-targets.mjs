/**
 * Shared bash/PowerShell command-line I/O extractor — ONE source of truth for "what files does this
 * command line READ, and what files does it WRITE". Consumed by block-secret-reads.mjs (FIX A, the
 * READ operands) and ownership-guard.mjs (FIX B, the WRITE targets).
 *
 * SCOPE, like the sibling gates (stash-scope-gate/worktree-scope-gate): it inspects command SPELLING
 * and is not a full shell parser. The low-level lexing (quotes, escapes, continuations, redirect
 * operators, heredoc bodies, `` `…` ``/`$(…)` substitution) lives in shell-lex.mjs; this module adds
 * the semantic layer. It resolves: quotes, backslash-escaped metacharacters, `\`+newline
 * continuations, redirects (`>`,`>>`,`&>`,`2>`,`>|`,`>&word`,`<`,`<>`), heredocs (bodies are
 * NOT commands), `` `…` ``/`$(…)` command substitution (recursed), comma-separated and attached
 * (`if=…`, `-LiteralPath:…`/`=…`) path operands, read verbs, grep pattern-vs-file (Select-String by
 * its parameter names), `git
 * show/diff/cat-file`, and PowerShell write cmdlets (`Set-Content`/`Add-Content`/`Out-File`/
 * `Tee-Object`). KNOWN MISSES (each fails toward NO-LOOSENING because block-secret-reads adds a
 * fail-CLOSED fallback, and ownership-guard fail-closes an unverifiable `..`-escaping write): a shell
 * alias/function, `eval`/`bash -c "$CMD"`, a variable-held target (`cat $F`), substitution INSIDE a
 * double quote, `xargs`, `env FOO=bar cmd`, `tee`/`cp` as a WRITE (cp/mv operands ARE read targets),
 * and `grep -f FILE`. An fd dup (`2>&1`) and an unresolvable expansion are dropped, never guessed.
 */

import { extractSubs, normalizeContinuations, stripHeredocs, tokenize } from "./shell-lex.mjs";

export { stripHeredocs } from "./shell-lex.mjs";

const words = (s) => new Set(s.trim().split(/\s+/));

// Commands whose non-option operands surface a file's CONTENTS (read) or copy it somewhere readable.
const READ_VERBS = words(
  "cat tac nl head tail less more most strings od xxd hexdump base64 dd sed awk source type " +
    "gc gi cpi mi cp mv scp rsync copy move get-content get-item import-csv import-clixml " +
    "copy-item move-item format-hex fhx openssl ssh-keygen ssh-add keytool jarsigner apksigner gpg",
);
// grep-family: the FIRST non-option operand is a PATTERN, not a file — only LATER operands are read.
const GREP_CMDS = words("grep egrep fgrep rg ag ack findstr");
const SELECT_STRING = words("select-string sls");
const GIT_READ_SUB = words("show diff cat-file");
const GIT_GLOBAL_VALUE_OPTS = words(
  "-C -c --git-dir --work-tree --namespace --exec-path --super-prefix --config-env",
);
const PASSTHROUGH_PREFIX = words("sudo command builtin");
// PowerShell content cmdlets whose target is an owned-file WRITE.
const WRITE_CMDLETS = words("set-content add-content out-file tee-object");
const CMDLET_PATH_OPTS = words("-path -literalpath -filepath");

function commandLeaf(tok) {
  const t = String(tok).toLowerCase().replaceAll("\\", "/");
  return t.slice(t.lastIndexOf("/") + 1).replace(/\.exe$/, "");
}
const isOption = (v) => v.startsWith("-") && v !== "-";
const unique = (arr) => [...new Set(arr.filter((s) => s != null && s !== ""))];

// A raw operand -> every path candidate inside it: the whole token, each comma-separated part, and
// the value after an `=` (`if=.env`, `--path=.env`) or after a `:` on an option (`-LiteralPath:.env`).
function splitPaths(v) {
  const out = [];
  for (const part of String(v).split(",")) {
    if (!part) continue;
    out.push(part);
    const eq = part.lastIndexOf("=");
    if (eq >= 0) out.push(part.slice(eq + 1));
    if (part.startsWith("-")) {
      const colon = part.indexOf(":");
      if (colon >= 0) out.push(part.slice(colon + 1));
    }
  }
  return out.filter(Boolean);
}

function cmdletWriteTargets(operands) {
  const targets = [];
  for (let i = 0; i < operands.length; i++) {
    const v = operands[i].v;
    const low = v.toLowerCase();
    if (CMDLET_PATH_OPTS.has(low)) {
      if (operands[i + 1]) targets.push(...splitPaths(operands[++i].v));
    } else if (/^-(?:path|literalpath|filepath)[:=]/.test(low)) {
      targets.push(...splitPaths(v));
    }
  }
  if (!targets.length) {
    const pos = operands.find((w) => !isOption(w.v));
    if (pos) targets.push(...splitPaths(pos.v));
  }
  return targets;
}

const TAKES_NUMBER = /^(?:-[mABC]|--(?:max-count|(?:after-|before-)?context))$/;
/** The files a grep-family command opens: every operand but its pattern. In doubt, a file. */
function searchedFiles(name, operands) {
  const slash = name === "findstr"; // its options are `/I`, `/C:text` (`//I` in Git Bash)
  // `-e PAT`, `-ne PAT`, `-ePAT`, `--regexp=PAT`, `-f FILE`, `/C:PAT`: then no operand is the pattern.
  const gives = slash ? /^\/{1,2}[cg]:/i : /^(?:-[a-zA-Z]*?[ef]|--(?:regexp|file)(?:=|$))/;
  let given = operands.some((o) => gives.test(o.v));
  const files = [];
  for (let i = 0; i < operands.length; i++) {
    const v = operands[i].v;
    if (slash ? /^\/{1,2}[a-z]+(?::|$)/i.test(v) : isOption(v)) {
      const next = operands[i + 1]?.v ?? "";
      if (!slash && /^(?:-[a-zA-Z]*e|--regexp)$/.test(v)) i++;
      else if (!slash && TAKES_NUMBER.test(v) && /^\d+$/.test(next)) i++;
      continue;
    }
    if (given) files.push(...splitPaths(v));
    else given = true;
  }
  return files;
}

/** Select-String names its operands: `-Path`, `-LiteralPath` and `-Include` are files; by place, the
 * pattern comes first unless `-Pattern` gives it. Names may be cut short (`-Pat`), in any case. Only a
 * list of files (`a.log, .env`) is followed; what comes after another list counts as a file. */
function selectStringFiles(operands) {
  const v = operands.map((o) => o.v);
  const files = [];
  const placed = [];
  let pattern = false;
  const listEnd = (i) => {
    let end = i;
    while (v[end + 1] !== undefined && (v[end].endsWith(",") || v[end + 1].startsWith(","))) end++;
    return end;
  };
  for (let i = 0; i < v.length; i++) {
    const [, name, glued] = /^-([a-z]+)(?::(.*))?$/i.exec(v[i]) ?? [];
    if (!name) {
      placed.push(v[i]);
      continue;
    }
    const is = (full, least) => name.length >= least && full.startsWith(name.toLowerCase());
    const isPattern = is("pattern", 3);
    const isFile =
      is("path", 1) || is("literalpath", 2) || is("include", 3) || /^(?:pspath|lp)$/i.test(name);
    const other = [
      ["encoding", 2],
      ["context", 2],
      ["exclude", 2],
      ["culture", 2],
      ["inputobject", 3],
    ].some(([full, least]) => is(full, least));
    if (!isPattern && !isFile && !other) continue; // a switch
    if (isPattern) pattern = true;
    if (isFile) {
      const end = listEnd(glued ? i : i + 1);
      files.push(...[glued ?? "", ...v.slice(i + 1, end + 1)].flatMap(splitPaths));
      i = end;
    } else if (!glued) i++;
  }
  return [...files, ...placed.slice(pattern ? 0 : 1).flatMap(splitPaths)];
}

function parseSegment(tokens, readTargets, writeTargets) {
  const w = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.t !== "redir") {
      w.push(t);
      continue;
    }
    const next = tokens[i + 1];
    const target = next && next.t === "word" ? next.v : null;
    if (t.dir === "out") {
      if (target && !target.startsWith("&")) writeTargets.push(...splitPaths(target));
      i++;
    } else if (t.dir === "in") {
      if (target) readTargets.push(...splitPaths(target));
      i++;
    } else if (t.dir === "readwrite") {
      if (target) {
        readTargets.push(...splitPaths(target));
        writeTargets.push(...splitPaths(target));
      }
      i++;
    } else if (t.dir === "heredoc" || t.dir === "herestring") {
      i++;
    }
  }
  let ops = w;
  while (ops.length && PASSTHROUGH_PREFIX.has(commandLeaf(ops[0].v))) ops = ops.slice(1);
  if (!ops.length) return;
  const name = commandLeaf(ops[0].v);
  const operands = ops.slice(1);

  if (WRITE_CMDLETS.has(name)) {
    for (const t of cmdletWriteTargets(operands)) writeTargets.push(t);
    return;
  }
  if (READ_VERBS.has(name)) {
    for (const op of operands) for (const p of splitPaths(op.v)) readTargets.push(p);
    return;
  }
  if (GREP_CMDS.has(name)) {
    readTargets.push(...searchedFiles(name, operands));
    return;
  }
  if (SELECT_STRING.has(name)) {
    readTargets.push(...selectStringFiles(operands));
    return;
  }
  if (name === "git") {
    let k = 0;
    while (k < operands.length && isOption(operands[k].v)) {
      if (!operands[k].v.includes("=") && GIT_GLOBAL_VALUE_OPTS.has(operands[k].v)) k++;
      k++;
    }
    if (k < operands.length && GIT_READ_SUB.has(operands[k].v)) {
      for (const op of operands.slice(k + 1)) {
        if (isOption(op.v)) continue;
        for (const p of splitPaths(op.v)) {
          readTargets.push(p);
          const colon = p.lastIndexOf(":");
          if (colon >= 0) readTargets.push(p.slice(colon + 1)); // `git show HEAD:.env`
        }
      }
    }
  }
}

/**
 * @param {string} cmd
 * @returns {{ readTargets: string[], writeTargets: string[] }}
 */
export function bashIoTargets(cmd) {
  const readTargets = [];
  const writeTargets = [];
  if (typeof cmd !== "string" || cmd === "") return { readTargets, writeTargets };
  const { stripped } = stripHeredocs(normalizeContinuations(cmd));
  const { blanked, subs } = extractSubs(stripped);
  for (const inner of subs) {
    const r = bashIoTargets(inner); // a command substitution's own reads/writes count for the host
    readTargets.push(...r.readTargets);
    writeTargets.push(...r.writeTargets);
  }
  let seg = [];
  for (const t of tokenize(blanked)) {
    if (t.t === "sep") {
      if (seg.length) parseSegment(seg, readTargets, writeTargets);
      seg = [];
    } else {
      seg.push(t);
    }
  }
  if (seg.length) parseSegment(seg, readTargets, writeTargets);
  return { readTargets: unique(readTargets), writeTargets: unique(writeTargets) };
}
