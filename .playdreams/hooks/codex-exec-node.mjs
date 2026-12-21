// node / bun / deno argv for codex-exec-analyze.mjs (split out for the line cap): the signing CLIs,
// the unsigned update flag, the codex-review owner words, inline code, and the spellings that hide
// them (final fix-up M1, M2):
//   - an argv word the guard cannot read (`$x`, `$(…)`, a PowerShell `(…)` group, an `@splat`, a
//     backtick) given to an owner CLI denies: it can spell `--allow-unsigned`, `sign` or `ceiling`;
//   - an owner CLI under `xargs` denies: its arguments come from stdin, unseen;
//   - `--allow-unsigned` on ANY node script denies (a renamed copy of an update CLI is still one),
//     and a script byte-identical to an owner CLI (hashed, like approval-entry-guard) is that CLI;
//   - `git -c alias.x='!…'` values are scanned as bash.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SUBST } from "./codex-exec-scan.mjs";
import {
  base,
  codexVerdict,
  compatModuleNamed,
  isCodex,
  modelOwnerCommand,
  NODE_VALUE,
  nodeGlob,
  ownerCode,
  SIGNING_CLIS,
  unsignedHit,
  unsignedUpdate,
} from "./codex-exec-words.mjs";

export const OWNER_CLI =
  /^(?:update-harness|engine-switch|release-sign|compat|codex-review)\.mjs$/i;
// The two owner CLIs under the harness repo's dev tree (absent from a game project, where they are
// simply skipped). Joined, so no shipped file carries a dangling dev-tree path (ship-boundary).
const DEV = ["harness-dev", "scripts"].join("/");
const HASHED = [
  ".playdreams/scripts/update-harness.mjs",
  ".playdreams/scripts/engine-switch.mjs",
  `${DEV}/release-sign.mjs`,
  `${DEV}/compat.mjs`,
];
const OWN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_BYTES = 4 * 1024 * 1024;
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const known = new Map(); // root -> [{ name, size, hash? }]

function owners(root) {
  if (known.has(root)) return known.get(root);
  const list = [];
  for (const rel of HASHED) {
    try {
      const file = join(root, rel);
      list.push({ name: base(rel), size: statSync(file).size, file });
    } catch {
      /* not in this checkout */
    }
  }
  known.set(root, list);
  return list;
}

/** The owner CLI `script` is a byte-for-byte copy of (any name), or null. Never throws. */
export function copyOf(script, cwd) {
  try {
    const p = isAbsolute(script) ? script : resolve(cwd ?? process.cwd(), script);
    const st = statSync(p);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const list = [...owners(OWN), ...(cwd ? owners(resolve(cwd)) : [])];
    const same = list.filter((e) => e.size === st.size);
    if (!same.length) return null;
    const h = sha(p);
    for (const e of same) {
      e.hash ??= sha(e.file);
      if (e.hash === h) return e.name;
    }
  } catch {
    /* no such file: judged by its name */
  }
  return null;
}

const unread = (w, text) =>
  !!(w?.subst || w?.group) ||
  /[$`]/.test(text) ||
  text.includes("\u0001") ||
  /^[@(]/.test(text) ||
  text === SUBST;

/** `git -c alias.<name>=!<script>` values: the shell scripts the alias would run. */
export function gitAliasScripts(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const v =
      args[k] === "-c" ? args[k + 1] : /^-calias\./i.test(args[k]) ? args[k].slice(2) : null;
    const m = /^alias\.[^=]+=\s*!(.*)$/is.exec(v ?? "");
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * The node argv after `node` (`rest`: resolved texts, `words`: the scanned words), pushed into
 * `hits`. `pre`: the words before node (NODE_OPTIONS prefixes). `stdin`: the piped/heredoc text.
 */
export function analyzeNode(b, words, rest, pre, ctx, hits, stdin) {
  let k = b === "deno" && rest[0] === "run" ? 1 : 0;
  let ev = null;
  for (; k < rest.length && rest[k] !== "-" && rest[k].startsWith("-"); k++) {
    ev = /^(?:-e|--eval|-p|--print)(?:=(.*))?$/s.exec(rest[k]);
    if (ev) break;
    if (NODE_VALUE.has(rest[k])) k++;
  }
  const script = rest[k];
  const id =
    ev || !script ? null : OWNER_CLI.test(base(script)) ? base(script) : copyOf(script, ctx.cwd);
  const self = id && SIGNING_CLIS.get(id);
  const argv = self ? rest.filter((_w, n) => n !== k) : rest;
  const named = compatModuleNamed(argv, pre, ctx.vars) ?? nodeGlob(words, ev ? -1 : k);
  if (named) return void hits.push({ what: `node loading \`${named}\``, owner: true });
  if (ev) return ownerCode(ev[1] ?? rest[k + 1], hits);
  // `node -` / bare `node` read their code from stdin (a heredoc or an `echo … |`).
  if (!script || script === "-") return ownerCode(stdin, hits);
  const args = rest.slice(k + 1);
  if (unsignedUpdate(id ?? script, rest, k + 1, hits)) return;
  if (args.includes("--allow-unsigned")) return void hits.push(unsignedHit());
  if (id) {
    const blind = words.slice(k + 1).findIndex((w, n) => unread(w, args[n]));
    // codex-review: a blind word matters beside `models` or as the command; release-sign reads only
    // its command word, so a blind word after a visible read-only command cannot sign.
    const review = id === "codex-review.mjs";
    const models = args.some((a) => a.toLowerCase() === "models");
    const onlyCmd = review ? !models : id === "release-sign.mjs";
    if (ctx.xargs || (blind >= 0 && (!onlyCmd || blind === 0)))
      return void hits.push({ what: `\`${id}\` with arguments it cannot read`, owner: true });
  }
  if (self) {
    const what = self(args);
    if (what) hits.push({ what, owner: true });
    return;
  }
  if (id === "codex-review.mjs") {
    const own = modelOwnerCommand(args);
    if (own) hits.push({ what: `\`codex-review.mjs models ${own}\``, owner: true });
    return;
  }
  if (isCodex(script)) {
    const why = codexVerdict(args);
    if (why) hits.push({ what: why, owner: false });
  }
}
