// A command as the shell runs it, where that can be read off the text: variables that hold a literal are
// filled in, a new temporary folder gets a name, and a plain `for` loop is written out item by item.
// `S=/tmp/x; cp a "$S/b"` is `cp a /tmp/x/b`. For the guards, which otherwise refuse a path they cannot
// place. And namedText: what is left of a command once its mere text is out. Pure, no spawn, no fs.
import { resolve } from "node:path";
import { MAX_EXPANDED } from "./guard-limits.mjs";
import { splitScripts } from "./interpreter-write-targets.mjs";
import { READERS } from "./shell-readers.mjs";
import { fillVariables } from "./shell-unwrap.mjs";
import { head, leaf, segments } from "./shell-write-args.mjs";

/** A pattern that may stand for an env file: a read of one is no plain read, so nothing is lifted. */
export const ENV_GLOB = /(?:^|[\s"'/=\\])\.(?:en?)?[*?[{]/;
const MKTEMP = /=(["']?)\$\(\s*mktemp\b[^()$`]*\)\1/g;
const LOOP =
  /\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n$`()<>"'{}]+)(?:;|\n)\s*do\s((?:(?!\bfor\b|\bwhile\b|\buntil\b|\bdone\b)[\s\S])*?)[;\n]\s*done\b/g;
const MAX_ITEMS = 60;

/** One turn of a loop. A string around the variable loses its quotes, so a `*` in the item still counts. */
function turn(body, name, item) {
  const v = `\\$(?:\\{${name}\\}|${name}(?!\\w))`;
  return body
    .replace(new RegExp(`"([^"\\s]*?)${v}([^"\\s]*)"`, "g"), (_all, a, b) => `${a}${item}${b}`)
    .replace(new RegExp(v, "g"), () => item);
}

/** Is a name given a value more than once, or by a command? Then no one value stands for it. */
function unsure(text, ps) {
  if (!ps && /\bprintf\s+-v/.test(text)) return true;
  const set = ps ? /\$(\w+)\s*[+]?=(?!=)/g : /(?:^|[\s;&|(])([A-Za-z_]\w*)\+?=/g;
  const names = [...text.matchAll(set)].map((m) => (ps ? m[1].toLowerCase() : m[1]));
  if (!ps)
    for (const [, list] of text.matchAll(/\bread((?:\s+-?\w+)+)/g))
      names.push(...list.trim().split(/\s+/));
  return new Set(names).size !== names.length;
}

/** The command with what is known filled in; the same text when there is nothing to fill in. */
export function plainForm(command, ps = false) {
  const text = String(command);
  if (unsure(text, ps) || ENV_GLOB.test(text)) return text;
  if (ps) return fillVariables(text, true) ?? text;
  const named = text.replace(MKTEMP, "=/tmp/pd-mktemp");
  const filled = fillVariables(named) ?? named;
  let size = 0;
  return filled.replace(LOOP, (all, name, list, body) => {
    const items = list.trim().split(/\s+/);
    size += items.length * body.length;
    if (items.length > MAX_ITEMS || size > MAX_EXPANDED) return all;
    return items.map((item) => turn(body, name, item)).join("\n");
  });
}

/** Is it in the cache, where an update leaves its drafts? No `*` there reaches a file of .playdreams itself. */
export const inCache = (p, cwd) =>
  /\/\.playdreams\/var\/cache\//i.test(resolve(cwd, String(p)).replaceAll("\\", "/"));

const DRAFTS = ".playdreams/var/cache/update"; // where an update leaves the files to finish
const HERE_STRING = /@(["'])\r?\n[\s\S]*?\n\1@/g; // PowerShell's
const STRING = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const RUNS = /exec|spawn|system|popen|subprocess/i; // a sentence in such code can be a command
/** The strings of inline code that can be a path. One with a blank in it is a sentence. */
const paths = (code) =>
  [...code.matchAll(STRING)]
    .map((m) => m[2])
    .filter((s) => (!/\s/.test(s) || RUNS.test(code)) && !s.includes(DRAFTS))
    // A script for the drafts names a file with its folder when it means the real one.
    .filter((s) => !code.includes(DRAFTS) || s.includes("/"));

const PRINTS = /^(?:sort|uniq|rg|jq|sed|g?awk|file|less|more|cd)$/; // what they write is seen as a target
const GIT_KEEPS =
  /^(?:add|commit|push|status|diff|log|show|grep|ls-files|blame|rev-parse|ls-tree|cat-file|check-ignore|branch|fetch)$/;
/** Does this command leave the files it names as they are? */
function keepsFiles(s) {
  const w = head(s.w);
  // `$f = Get-Item x`: the name lives on in the variable.
  const sets = s.w.some(
    (v) => /^\$?[A-Za-z_]\w*(?:\+?=|$)/.test(v) && (v.includes("=") || v[0] === "$"),
  );
  if (!w.length || (w.length !== s.w.length && sets)) return false;
  if (s.redirs.some((p) => p !== "/dev/null")) return false;
  const verb = leaf(w[0]);
  if (verb === "git") return GIT_KEEPS.test(w[1] ?? "");
  if (verb === "find") return !w.some((v) => /^-(?:exec|ok|delete|fprint|fls)/.test(v));
  return READERS.has(verb) || PRINTS.test(verb);
}

/**
 * The text in which a guarded name may be a file: without the parts that only read or print, and of inline
 * code only the strings that can be a path. A name in a search, a message or a sentence is not in it.
 */
export function namedText(command) {
  const { rest, scripts } = splitScripts(String(command).replace(HERE_STRING, "_"));
  const code = scripts.flatMap(paths).join("\n");
  if (/\$\(|`|<\(/.test(rest)) return `${rest}\n${code}`;
  const { segs } = segments(rest);
  const lines = [];
  for (const s of segs) {
    if (s.pipeIn && lines.length) lines.at(-1).push(s);
    else lines.push([s]);
  }
  const kept = lines.filter((line) => !line.every(keepsFiles)).flat();
  return `${kept.map((s) => [...s.w, ...s.redirs].join(" ")).join("\n")}\n${code}`;
}
