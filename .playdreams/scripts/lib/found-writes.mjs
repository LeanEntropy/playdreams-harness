// The files a command finds first and then writes or deletes: `find a -name '*.x' -delete`,
// `grep -rl x a | xargs sed -i …`, `rm $(find a)`, `find a | while read f; do rm "$f"; done`. No name of a
// file stands in such a command, so shell-write-targets.mjs cannot give one. Here: which places are
// searched, and whether a given file there would be found and changed. Pure, no fs.
import { dirname, isAbsolute, resolve } from "node:path";
import { globToRegex } from "../../hooks/lib/key-path-glob.mjs";
import { changeDir } from "./shell-cd.mjs";
import { commandForms } from "./shell-unwrap.mjs";
import { head, leaf, segments } from "./shell-write-args.mjs";
import { shellWriteTargets } from "./shell-write-targets.mjs";

const FOUND = "PD_FOUND"; // stands for the found file in the command that is given it
const quote = (v) => (/^[\w./:=@%+-]+$/.test(v) ? v : `'${v.replaceAll("'", `'"'"'`)}'`);
const slash = (p) => String(p).replaceAll("\\", "/");

/** Does `text`, a command with FOUND in it, write or delete that file? */
function changes(text) {
  const forms = [{ tool: "Bash", command: text }, ...commandForms(text)];
  return forms.some(({ command }) => {
    const { edits, fills } = shellWriteTargets(command, { bash: true });
    return [...edits, ...fills, ...formatted(command)].includes(FOUND);
  });
}
/** The words of a command that is handed the found files; `sh -c '… "$1"' _ {}` gets them as `$1`, `$@`. */
function runs(words) {
  const c = words.indexOf("-c");
  const out = [...words];
  if (/^(?:ba|z|da|k)?sh$/.test(leaf(words[0] ?? "")) && c > 0 && out[c + 1])
    out[c + 1] = out[c + 1]
      .replace(/\bfor (\w+)(?= *[;\n])/g, 'for $1 in "$@"')
      .replace(/"?\$\{?[@*01]\}?"?/g, () => FOUND);
  return changes(out.map(quote).join(" "));
}

const NAME = /^-i?(?:name|path|wholename)$/;
/** find's tests as alternatives (`-o`), each with the names and paths a file must have. */
function findSpec(ops) {
  const at = ops.findIndex((v) => /^[-(!]/.test(v));
  const starts = ops.slice(0, at < 0 ? undefined : at);
  const max = Number(ops[ops.indexOf("-maxdepth") + 1 || ops.length] ?? Number.NaN);
  const any = [{ names: [], paths: [], type: "", none: false }];
  for (let i = Math.max(at, 0); i < ops.length; i++) {
    const rule = any.at(-1);
    if (/^-(?:o|or)$/.test(ops[i])) any.push({ names: [], paths: [], type: "", none: false });
    else if (/^(?:!|-not)$/.test(ops[i]))
      i += 2; // what it leaves out is not taken into account
    else if (NAME.test(ops[i]))
      rule[/name$/.test(ops[i]) && !/whole/.test(ops[i]) ? "names" : "paths"].push(ops[++i] ?? "");
    else if (ops[i] === "-type") rule.type = ops[++i] ?? "";
    else if (/^-(?:prune|empty)$/.test(ops[i])) rule.none = true; // no released file is empty
  }
  return { starts: starts.length ? starts : ["."], any, max: Number.isNaN(max) ? Infinity : max };
}

/** `git ls-files DIR`, `git grep -l x DIR`: the tracked files under DIR. */
function gitListing(ops) {
  const at = ops.findIndex((v) => /^(?:ls-files|grep)$/.test(v));
  if (at < 0) return null;
  const rest = ops.slice(at + 1);
  if (ops[at] === "grep") return listing(["grep", "-r", ...rest]);
  return { starts: rest.filter((v) => !v.startsWith("-")), any: EVERY, max: Infinity };
}

const EVERY = [{ names: [], paths: [], type: "f", none: false }];
/** What a command that prints file names looks through, or null. */
function listing(w) {
  const verb = leaf(w[0] ?? "");
  const ops = w.slice(1);
  if (verb === "find") return findSpec(ops);
  if (verb === "git") return gitListing(ops);
  const words = ops.filter((v) => !v.startsWith("-"));
  if (/^(?:[ef]?grep|rg)$/.test(verb)) {
    if (!ops.some((v) => /^-[a-zA-Z]*[lL]|^--files/.test(v))) return null;
    const names = ops.flatMap((v) => /^--include=(.*)/.exec(v)?.[1] ?? []);
    const any = names.length ? names.map((n) => ({ ...EVERY[0], names: [n] })) : EVERY;
    const inside =
      verb === "rg" || ops.some((v) => /^-[a-zA-Z]*[rR]|^--recursive|^--deref/.test(v));
    const from = words.slice(ops.some((v) => /^-[ef]$/.test(v)) ? 0 : 1);
    // rg passes over `.playdreams` unless it is named.
    const starts = from.length || verb === "rg" ? from : ["."];
    const given = ops[ops.findIndex((v) => v === "-e") + 1 || ops.length];
    return { starts, any, max: inside ? Infinity : 0, text: given ?? words[0] ?? "" };
  }
  return /^(?:ls|echo|printf)$/.test(verb) ? { starts: words, any: EVERY, max: 0 } : null;
}

/** The commands `find` itself runs on what it finds, each with FOUND for `{}`. */
function actions(ops) {
  const out = ops.includes("-delete") ? [["rm", FOUND]] : [];
  for (let i = 0; i < ops.length; i++) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(ops[i])) continue;
    const end = ops.findIndex((v, k) => k > i && /^(?:\\?;|\+)$/.test(v));
    out.push(
      ops.slice(i + 1, end < 0 ? undefined : end).map((v) => v.replaceAll("{}", () => FOUND)),
    );
  }
  return out;
}

function xargs(ops) {
  const first = ops.findIndex(
    (v, i) => !v.startsWith("-") && !/^-[IinLPsd]$/.test(ops[i - 1] ?? ""),
  );
  const options = ops.slice(0, Math.max(first, 0));
  const at = options.findIndex((v) => /^-[Ii]/.test(v));
  const run = first < 0 ? [] : ops.slice(first);
  if (at < 0) return [...run, FOUND];
  const mark = options[at].slice(2) || options[at + 1] || "{}";
  return run.map((v) => v.replaceAll(mark, () => FOUND));
}

const LIST = String.raw`\$\(((?:[^()]|\([^()]*\))*)\)|` + "`([^`]*)`";
const IN_LOOP = new RegExp(
  `\\bfor\\s+(\\w+)\\s+in\\s+(?:${LIST})\\s*[;\\n]\\s*do\\b([\\s\\S]*?)\\bdone\\b`,
  "g",
);
const READ_LOOP =
  /([^;\n&]+)\|\s*while\s+(?:IFS=\S*\s+)?read\s+(?:-\w+\s+(?:''\s+)?)*(\w+)\s*[;\n]\s*do\b([\s\S]*?)\bdone\b/g;
const GIVEN = new RegExp(`(?:^|[;&|\\n])([^;&|\\n]*?)(?:"?(?:${LIST})"?)([^;&|\\n]*)`, "g");

/** A loop's body with FOUND for its variable. `${f%.new}` is the file without that ending. */
function body(text, name) {
  const cut = new RegExp(`"?\\$\\{${name}%%?([^}*]*)\\}"?`, "g");
  const ending = cut.exec(text)?.[1] ?? "";
  const plain = text.replace(cut, () => FOUND);
  const use = new RegExp(`"?\\$(?:\\{${name}\\}|${name}(?!\\w))"?`, "g");
  // With both in it (`mv "$f" "${f%.new}"`), what counts is the file without the ending.
  return { run: plain.replace(use, ending ? "PD_LISTED" : FOUND), ending };
}

/** The searches whose finds the command changes: [{ dir, starts, any, max, ending }]. */
export function foundWrites(command) {
  const cmd = String(command ?? "");
  if (!/\b(?:find|xargs|[ef]?grep|rg|ls|ls-files)\b/.test(cmd)) return [];
  const out = [];
  const state = { dir: "", changed: false, lost: false };
  const add = (spec, ending = "") => spec && out.push({ ...spec, dir: state.dir ?? "", ending });
  let up = null;
  for (const seg of segments(cmd).segs) {
    const w = head(seg.w);
    if (!seg.pipeIn) up = null;
    if (changeDir(w, state, {})) continue;
    const verb = leaf(w[0] ?? "");
    if (verb === "find" && actions(w.slice(1)).some(runs)) add(findSpec(w.slice(1)));
    if (verb === "xargs" && up && runs(xargs(w.slice(1)))) add(up);
    up ??= listing(w);
  }
  const listed = (text) => {
    for (const { w } of segments(text).segs) {
      const got = listing(head(w));
      if (got) return got;
    }
    return null;
  };
  for (const [, name, a, b, text] of cmd.matchAll(IN_LOOP)) {
    const { run, ending } = body(text, name);
    if (changes(run)) add(listed(a ?? b), ending);
  }
  for (const [, from, name, text] of cmd.matchAll(READ_LOOP)) {
    const { run, ending } = body(text, name);
    if (changes(run)) add(listed(from), ending);
  }
  for (const [, before, a, b, after] of cmd.matchAll(GIVEN))
    if (!/\bfor\s+\w+\s+in\s*$/.test(before) && changes(`${before} ${FOUND} ${after}`))
      add(listed(a ?? b));
  return out;
}

const glob = (g) => globToRegex(slash(g).replaceAll("*", "**"), { platform: "win32" });
/**
 * Would the search find `file`? Both absolute, with `/`; `isDir`: the file is a folder. A grep lists only
 * files with its text in them: `holds(text)` says whether this one has it. Without `holds` it counts below
 * a folder of .playdreams, for from the project's root its finds are the user's own code.
 */
export function finds(spec, file, resolveFrom, isDir = false, holds = null) {
  if (holds && spec.text !== undefined && !holds(spec.text)) return false;
  return spec.starts.some((start) => {
    const from = slash(resolveFrom(spec.dir, start)).replace(/\/$/, "");
    if (!holds && spec.text !== undefined && !/\/\.playdreams\/[^/]/i.test(from)) return false;
    const depth = from.split("/").length;
    const parts = file.split("/");
    if (parts.length < depth || !glob(from).test(parts.slice(0, depth).join("/"))) return false;
    if (parts.length - depth > spec.max) return false;
    const name = parts.at(-1) + spec.ending;
    const typed = [slash(start).replace(/\/$/, ""), ...parts.slice(depth)].join("/") + spec.ending;
    return spec.any.some(
      (r) =>
        !r.none &&
        (!r.type || (r.type === "d") === isDir) &&
        r.names.every((n) => glob(n).test(name)) &&
        r.paths.every((p) => glob(p).test(typed)),
    );
  });
}

/** Does the command find and change one of `names` in a project's `.playdreams/<folder>`, or that folder?
 * The project: this folder, one above it, or the one whose .playdreams is named. `folder`: "" for
 * .playdreams itself. `names` null: any `.json`, as the search itself spells it. `holds`: see finds. */
export function findsIn(cmd, cwd, folder, names, holds) {
  const specs = foundWrites(cmd);
  if (!specs.length) return false;
  const from = (dir, start) => resolve(cwd, dir, start);
  const roots = new Set([cwd]);
  for (const at of roots) roots.add(dirname(at));
  for (const { dir, starts } of specs)
    for (const s of starts) {
      const [, root] = /^(.*?)[\\/]\.playdreams(?:[\\/]|$)/i.exec(from(dir, s)) ?? [];
      if (root) roots.add(root);
    }
  const spelled = () =>
    specs
      .flatMap((s) => s.any.flatMap((r) => r.names))
      .map((n) => n.replace(/\.json$|\*$/i, "").replace(/[*?]/g, "1"));
  const files = names ?? ["F-1", ...spelled()].map((n) => `${n}.json`);
  return [...roots].some((root) => {
    const pd = `${slash(root).replace(/\/$/, "")}/.playdreams`;
    const steps = folder.split("/").filter(Boolean);
    const parts = steps.map((_, i) => `${pd}/${steps.slice(0, i + 1).join("/")}`);
    const dir = parts.at(-1) ?? pd;
    return specs.some(
      (spec) =>
        files.some((n) => finds(spec, `${dir}/${n}`, from, false, holds)) ||
        [pd, ...parts].some((d) => finds(spec, d, from, true, holds)),
    );
  });
}

const RUNNERS = /^(?:npx|pnpx|bunx|yarn|pnpm|npm|bun|exec|dlx|x|run|--|-y|--yes)$/;
/** The files a formatter is told to rewrite by name: `npx prettier --write a.mjs`. */
export function formatted(cmd) {
  const state = { dir: "", changed: false, lost: false };
  const from = (v) => (state.dir && !isAbsolute(v) ? `${state.dir}/${v}` : v);
  return segments(cmd).segs.flatMap(({ w: words }) => {
    let w = head(words);
    if (changeDir(w, state, {})) return [];
    while (w.length && RUNNERS.test(leaf(w[0]))) w = w.slice(1);
    if (!/^(?:prettier|eslint|biome)$/.test(leaf(w[0] ?? ""))) return [];
    const writes = w.some((v) => /^(?:--(?:write|fix|unsafe|apply)\b|-[a-z]*w[a-z]*$)/.test(v));
    return writes
      ? w
          .slice(1)
          .filter((v) => !v.startsWith("-"))
          .map(from)
      : [];
  });
}
