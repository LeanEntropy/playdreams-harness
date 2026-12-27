// Ways a command shows or sends a secret file that the shared read-operand extractor does not see:
// a prefix before the verb (`X=1 cat .env`, `time`, `if … then`), more readers (`wc`, `sort`, `jq`),
// a glob that spells the name (`.e[n]v`), names piped into a reader (`ls .env | xargs cat`), uploads
// (`curl -F f=@.env`) and inline code that opens a variable. Paths only; `isSecret` decides.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { interpreterScripts } from "../../scripts/lib/interpreter-write-targets.mjs";
import { xargsCommand } from "../../scripts/lib/shell-readers.mjs";
import { head, leaf, optValues, readsEnv, segments } from "../../scripts/lib/shell-write-args.mjs";
import { ghCommand, gitCommand, messageFiles } from "./message-files.mjs";
import { globFindsSecret, globMayMatchSecret } from "./secret-glob.mjs";
import { nameIsSecret } from "./secret-names.mjs";

const words = (s) => new Set(s.split(" "));
const READERS = words(
  "cat tac nl head tail less more most strings od xxd hexdump base64 dd sed awk gawk source . type " +
    "gc gi get-content get-item import-csv ipcsv import-clixml wc sort uniq cut paste rev diff cmp " +
    "comm fold fmt expand unexpand column jq yq pr join split shuf iconv look bat cp mv scp rsync " +
    "copy move copy-item move-item cpi mi openssl gpg vim vi nano view perl ruby",
);
const UPLOADERS = words(
  "curl wget scp sftp ftp nc ncat aws az gsutil gcloud rclone http https xh xhs iwr irm " +
    "invoke-webrequest invoke-restmethod",
);
const GREPS = words("grep egrep fgrep rg select-string sls");
const WRAPPERS = words("timeout nice ionice stdbuf setsid"); // run the command after their options
const LISTERS = words("ls dir gci get-childitem get-item gi find echo printf resolve-path");
const PY_PRINTS = /^(?:json\.tool|base64|quopri|tokenize)$/; // `python -m X file` prints the file
const LEAVES_OUT = /^(?:--exclude|--ignore|-not|!)$/; // the next word is left out, not read

/** An operand as the paths it may hold: `f=@.env`, `f=<.env`, `f=@".env"`, `@.env`, `host:.env`. */
const pathsIn = (v) =>
  [v, v.replace(/^-[TdFK]/, ""), ...v.split(/[=@,;]/).slice(1)].map((p) =>
    p.replace(/^[@<]?"?|"$/g, ""),
  );

const COPIES_OUT = /^(?:scp|sftp|aws|gsutil|gcloud|rclone)$/; // every operand is a file or a place
// The next word is a text. `-d` is a description for a gist, but "draft" for a release.
const GH_TEXT = {
  gist: /^(?:-[df]|--(?:desc|filename))$/,
  release: /^(?:-[nt]|--(?:notes|title|target))$/,
};
const GH_TEXT_IS = /^--(?:desc|filename|notes|title|target)=/;
// The next word is a whole file name, or the file is glued on (`-sT` holds curl's plain switches too).
const SENT_NEXT = /^(?:-[sSfLkvigIjlnNpqR#\d]*T|--(?:upload|post|body)-file)$/;
const SENT_GLUED = /^(?:-[sSfLkvigIjlnNpqR#\d]*T|--(?:upload|post|body)-file=|-[iI]n[fF]ile:)(.+)/;
const SENT_AT = /(?:^|=|^-[dF])(?:@|(?<==)<)"?([^;"]+)/;
/** Files sent under a name with a space: `-F "f=@my dir/.env"`, `gh gist create "my dir/.env"`. */
const spacedFiles = (verb, ops, noun) =>
  ops.flatMap((v, i) => {
    if (verb === "gh")
      return GH_TEXT[noun]?.test(ops[i - 1] ?? "") || GH_TEXT_IS.test(v)
        ? []
        : [v.replace(/#[^/\\]*$/, "")];
    const before = ops[i - 1] ?? "";
    if (verb === "aws" && before === "--metadata") return [];
    if (verb === "az") return /^(?:-f|--(?:file|source)(?:-path)?)$/.test(before) ? [v] : [];
    const at = (/^(?:https?|xhs?)$/.test(verb) ? /^[\w.[\]-]+=?@(.+)/ : SENT_AT).exec(v)?.[1];
    const named = before === "--data-urlencode" ? /^[^=@]*@(.+)/.exec(v)?.[1] : undefined;
    const file = at ?? named ?? SENT_GLUED.exec(v)?.[1];
    if (file) return [file];
    const whole = SENT_NEXT.test(before) || before.toLowerCase() === "-infile";
    return whole || (COPIES_OUT.test(verb) && !v.startsWith("-")) ? [v] : [];
  });

/** The same for `gh api`: `--input FILE`, `-F "x=@FILE"`; `-f` sends its value as it is. */
const spacedInput = (ops) =>
  ops.flatMap((v, i) => {
    const before = ops[i - 1] ?? "";
    const file =
      before === "--input" ? v : /^(?:--input=|(?:-F|--field=)?[^=\s]*=@)(.+)/.exec(v)?.[1];
    return file && !/^(?:-f|--raw-field)$/.test(before) ? [file] : [];
  });

/** `isSecret(path)`; → true when the command shows or sends one. `ps`: the PowerShell tool, where a
 * listed file goes down the pipe as a file, and `cat` and `type` open it. */
export function showsSecret(cmd, isSecret, { ps = false } = {}) {
  const secretFile = (v) => {
    const last = v.replaceAll("\\", "/").split("/").pop();
    return isSecret(v) || (/^\{?\./.test(last) && /[*?[{]/.test(last) && globMayMatchSecret(last));
  };
  const secret = (v) => !/\s/.test(v) && secretFile(v); // with a space: a text, unless known as a file
  const operands = (ops) =>
    ops.filter((_, i) => !LEAVES_OUT.test(ops[i - 1] ?? "") && !/^--exclude=/.test(ops[i]));
  const judge = (command) => {
    const { segs, subs } = segments(command);
    let named = false; // a secret name is on its way down the pipe
    let listed = false; // the file itself is: `Get-ChildItem .env | Select-String KEY`
    for (const seg of segs) {
      if (!seg.pipeIn) named = listed = false;
      let w = head(seg.w);
      while (w[0] === "!" || WRAPPERS.has(leaf(w[0] ?? "")))
        w = head(w.slice(1).filter((_v, k, a) => k >= a.findIndex((x) => /^[A-Za-z./]/.test(x))));
      if (leaf(w[0] ?? "") === "cmd" && /^\/c$/i.test(w[1] ?? ""))
        w = w.slice(2).join(" ").split(" ");
      const verb = leaf(w[0] ?? "");
      const ops = operands(w.slice(1));
      if (verb === "xargs") {
        if (optValues(w.slice(1), "a", /^--arg-file$/, "EIdLnPs").some(secret)) return true;
        const fed = /\bxargs\b[^;&|\n<]*<<<\s*["']?([^\s"';&|]+)/.exec(command)?.[1];
        if (fed && secret(fed)) named = true;
      }
      if (named && verb === "xargs") {
        const run = leaf(xargsCommand(w.slice(1))?.[0] ?? "cat");
        if (READERS.has(run) || GREPS.has(run) || UPLOADERS.has(run)) return true;
      }
      if (named && /^(?:get-content|gc)$/.test(verb)) return true;
      if (named && ps && /^(?:cat|type)$/.test(verb)) return true;
      if (listed && /^(?:select-string|sls|format-hex|fhx)$/.test(verb)) return true;
      if (
        named &&
        /^(?:%|foreach-object|foreach)$/.test(verb) &&
        w.some((v) => READERS.has(leaf(v)))
      )
        return true;
      if (READERS.has(verb) && ops.some(secret)) return true;
      if (/^(?:python[\d.]*|py)$/.test(verb)) {
        const m = ops.indexOf("-m");
        if (m >= 0 && PY_PRINTS.test(ops[m + 1] ?? "") && ops.slice(m + 2).some(secret))
          return true;
      }
      // A file that does not parse is quoted in the error.
      if (verb === "node" && ops.some((v) => /^(?:-c|--check)$/.test(v)) && ops.some(secret))
        return true;
      if (messageFiles(verb, ops).some(secretFile)) return true;
      // `HEAD:.env`; the `//host` of an address would be looked up as a Windows network drive.
      const inGit = (v) => (/^[a-z][\w+.-]*:\/\//i.test(v) ? [v] : [v, ...v.split(":")]);
      if (verb === "git" && gitPrints(ops, (v) => inGit(v).some(secret))) return true;
      const gh = verb === "gh" ? ghCommand(ops) : {};
      const ghSends = /^(?:gist (?:create|new|edit)|release (?:create|new|upload))$/.test(
        `${gh.noun} ${gh.act}`,
      );
      // `gh api --input FILE` and `-F x=@FILE`; the word after --jq is a filter.
      const body = ops.filter((_v, i) => !/^(?:--jq|-q)$/.test(ops[i - 1] ?? ""));
      if (gh.noun === "api" && body.some((v) => pathsIn(v).some(secret))) return true;
      if (gh.noun === "api" && spacedInput(body).some(secretFile)) return true;
      if (UPLOADERS.has(verb) || ghSends) {
        if (ops.some((v) => pathsIn(v).some(secret))) return true;
        if (spacedFiles(verb, ops, gh.noun).some(secretFile)) return true;
      }
      if (GREPS.has(verb)) {
        const file = ops.find((v, i) => ops[i - 1] === "-f" || /^--file=/.test(v));
        if (file && secret(file.replace(/^--file=/, ""))) return true;
        if (seg.pipeIn && ops.some(secret)) named = true;
      }
      if (verb === "find") {
        const at = ops.findIndex((v) => /^-exec(?:dir)?$/.test(v));
        const run = leaf(ops[at + 1] ?? "");
        const hit = ops.slice(0, at < 0 ? undefined : at).some(secret);
        if (hit && at >= 0 && (READERS.has(run) || UPLOADERS.has(run) || GREPS.has(run)))
          return true;
      }
      if (LISTERS.has(verb) && ops.some(secret)) {
        named = true;
        listed = /^(?:ls|dir|gci|get-childitem|get-item|gi)$/.test(verb);
      }
      if (ps && w.length === 1 && !seg.pipeIn && secret(w[0])) named = true; // `".env" | Get-Content`
    }
    if ([...command.matchAll(/\$\(<\s*([^\s)]+)\)/g)].some((m) => secret(m[1]))) return true;
    return subs.some(judge);
  };
  return judge(cmd) || interpreterScripts(cmd).some((code) => opensVariable(code, secret));
}

const MOVES = /\b(?:cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)\b/i;
/** Is the folder a glob names (`src/**`) really there? */
const holdsFolder = (glob, cwd) =>
  existsSync(resolve(cwd ?? ".", glob.replace(/[^/]*[*?[{].*$/, "") || "."));
const NAMES_ONLY = /^(?:-[lc]|--files(?:-with-matches|-without-match)?|--count(?:-matches)?)$/;
/** The names `grep -r --include='.env*'` and `rg -g .env` open: a recursive search prints from them. An
 * rg glob comes back as spelled, and as `.env` too when the Grep tool would refuse it. That check may
 * clear a folder it looked through, so it is only asked where the search surely starts in `cwd`. */
export const searchedNames = (cmd, { cwd, publisherNames = [] } = {}) =>
  segments(cmd).segs.flatMap(({ w: words }) => {
    const w = head(words);
    if (leaf(w[0] ?? "") === "rg") {
      // After another option the word may be that option's value: `-e -l`.
      if (w.some((v, i) => NAMES_ONLY.test(v) && (i === 1 || w[i - 1][0] !== "-"))) return [];
      const reaches = (v) =>
        MOVES.test(cmd) || !holdsFolder(v, cwd)
          ? globMayMatchSecret(v, publisherNames)
          : globFindsSecret(v, {
              bases: [cwd],
              extraNames: publisherNames,
              isSecret: nameIsSecret,
            });
      return optValues(w.slice(1), "g", /^--i?glob$/, "eftTmABCrMjdE")
        .map((v) => v.replace(/^=/, ""))
        .filter((v) => v[0] !== "!")
        .flatMap((v) => (reaches(v) ? [v, ".env"] : [v]));
    }
    return /^[ef]?grep$/.test(leaf(w[0] ?? ""))
      ? optValues(w.slice(1), "", /^--include$/, "").map((v) =>
          /^\{?\./.test(v) && globMayMatchSecret(v) ? ".env" : v,
        )
      : [];
  });

/** A `gh … --jq` filter that reads `env` or `$ENV` prints this session's variables, keys included. */
export const printsKeys = (cmd) => {
  const { segs, subs } = segments(cmd);
  const filters = ({ w }) =>
    leaf(w[0] ?? "") === "gh" ? optValues(w.slice(1), "q", /^--jq$/, "RfFHXtpLsBbm") : [];
  return (
    segs.some((s) => filters({ w: head(s.w) }).some((v) => readsEnv(v))) || subs.some(printsKeys)
  );
};

const NO_PATCH =
  /^(?:--stat|--shortstat|--numstat|--name-only|--name-status|--no-patch|-s|--quiet|--raw)$/;
/** `git grep KEY .env`, `git log -p -- .env`, `git diff .env`: a Git command that prints the file. */
function gitPrints(ops, secret) {
  const { sub, args } = gitCommand(ops);
  const has = (re) => args.some((v) => re.test(v));
  if (sub === "grep") {
    if (
      has(/^(?:-[a-zA-Z]*[lLqc][a-zA-Z]*|--files-with(?:out)?-match(?:es)?|--name-only|--count)$/)
    )
      return false;
    const given = has(/^(?:-e|-f)/);
    const named = args.filter((v, i) => !v.startsWith("-") && !/^-[ef]$/.test(args[i - 1] ?? ""));
    return named.slice(given ? 0 : 1).some(secret);
  }
  if (!args.some(secret)) return false;
  if (/^(?:blame|annotate|cat-file)$/.test(sub)) return true;
  if (/^(?:log|whatchanged|reflog)$/.test(sub))
    return has(/^(?:-p|-u|--patch.*|-U\d+|--unified.*|-L.*|-c|--cc|-m)$/);
  return (
    /^(?:show|diff|diff-tree|diff-index|diff-files|range-diff|format-patch)$/.test(sub) &&
    !(has(NO_PATCH) && !has(/^(?:-p|-u|--patch.*)$/))
  );
}

const OPENS =
  /\b(?:readFile(?:Sync)?|createReadStream|open|read_text|read_bytes)\s*\(\s*([^)"'\s,]*)/gi;
/** Inline code that opens a name it holds in a variable, and spells a secret file somewhere. */
function opensVariable(code, secret) {
  // `map(open, ['.env'])`, `f = open`: the function itself handed on.
  const handed = /[=(,]\s*(?:open|\w*\.?readFile(?:Sync)?)\s*(?:[,;)\n]|$)/.test(code);
  if (!handed && ![...code.matchAll(OPENS)].some((m) => /^[A-Za-z_$]/.test(m[1]))) return false;
  return [...code.matchAll(/(["'])([^"'\n]+)\1/g)].some((m) => secret(m[2]));
}
