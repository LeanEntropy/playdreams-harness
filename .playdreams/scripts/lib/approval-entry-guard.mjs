// approval-entry-guard — does a shell command execute or import an approval-minting entrypoint?
// The person's approvals (`approve release <id>`, `approve budget <id>`) are minted only by the
// UserPromptSubmit hook (hooks/prompt-record.mjs) and the modules it calls: the owner-prompt recorder
// (lib/owner-prompts.mjs), the release signer (lib/release-approval.mjs), the budget applier
// (budget-requests.mjs) and the spend approver (spend-approvals.mjs, `approve spend <id>`). An agent that pipes a forged UserPromptSubmit payload into the hook, or
// imports one of those modules, mints an approval that verifies. release-guard and budget-guard deny
// any shell command that:
//   - names one of them, in any spelling the shell would still resolve: either slash, any case,
//     quotes or `+` concatenation squashed out, a glob (`prompt-rec*.mjs`), `node -e "import(…)"`,
//     `--import=`, a `file://` URL — tests (`*.test.*`) and the data files (`*.jsonl`) excepted;
//   - runs a file that IS one of them under another name: every operand that exists on disk is
//     resolved through symlinks (realpath) and, at an equal size, compared by sha256 (a hard link or
//     a byte-for-byte copy).
// Inert pipelines (grep, cat, git log, a sed print) are skipped: see inert-scan.mjs.
// A reader feeding an interpreter is scanned together with that interpreter.
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY: a hook payload carries no unforgeable provenance, so a
// script that assembles the path at runtime, or an edited copy, still slips past. Never spawns.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GuardLimit } from "./guard-limits.mjs";
import { isInert, scanText } from "./inert-scan.mjs";

export { isInert };

const OWN = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."); // this .playdreams
export const ENTRY_FILES = Object.freeze([
  "hooks/prompt-record.mjs",
  "scripts/lib/owner-prompts.mjs",
  "scripts/lib/release-approval.mjs",
  "scripts/budget-requests.mjs",
  "scripts/budget-terminal.mjs",
  "scripts/spend-approvals.mjs",
]);
// `owner-prompts` also names the maintainer's KB prompt recorder (kb-owner-prompts.mjs).
const NAME_RE =
  /(?:prompt-record|owner-prompts|release-approval|budget-requests|budget-terminal|spend-approvals)(?![\w-]|\.(?:jsonl?|test\.))/i;
const SQUASH_RE = /["'`^+\s\\]/g;
const MAX_BASES = 128;
const MAX_LOOKUPS = 40_000; // files looked up for one command
const MAX_BYTES = 4 * 1024 * 1024;

const winCase = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const cache = new Map();
/** The entrypoint files on this box: { real, size, file } each, hashes computed on demand. */
function entries(cwd) {
  const roots = new Set([OWN, resolve(cwd, ".playdreams")]);
  if (process.env.CLAUDE_PROJECT_DIR)
    roots.add(resolve(process.env.CLAUDE_PROJECT_DIR, ".playdreams"));
  const key = [...roots].join("|");
  if (cache.has(key)) return cache.get(key);
  const out = [];
  for (const root of roots)
    for (const rel of ENTRY_FILES) {
      const file = join(root, rel);
      try {
        const st = statSync(file);
        if (st.isFile()) out.push({ file, real: winCase(realpathSync(file)), size: st.size });
      } catch {
        /* not installed here */
      }
    }
  cache.set(key, out);
  return out;
}

const globRe = (t) =>
  new RegExp(
    `^${t
      .replace(/[.+^$()|\\]/g, "\\$&")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, ".")
      .replace(/\{([^}]*)\}/g, (_, a) => `(?:${a.split(",").join("|")})`)}$`,
    "i",
  );

function fileHit(p, list) {
  let st;
  try {
    st = statSync(p);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  let real;
  try {
    real = winCase(realpathSync(p));
  } catch {
    return null;
  }
  const byPath = list.find((e) => e.real === real);
  if (byPath) return byPath.file;
  if (st.size > MAX_BYTES || !list.some((e) => e.size === st.size)) return null;
  const h = sha(p);
  for (const e of list) {
    if (e.size !== st.size) continue;
    if (!e.hash) e.hash = sha(e.file);
    if (e.hash === h) return e.file;
  }
  return null;
}

const operands = (text) => text.split(/[\s"'`;|&<>()=,]+/).filter((t) => t && !t.startsWith("-"));

// Retain both standalone and chained cd bases, including changes outside the scanned pipeline.
function commandBases(raw, cwd) {
  const bases = new Set([cwd]);
  let dir = cwd;
  const all = operands(raw);
  for (let i = 0; i < all.length - 1; i++) {
    if (!/^(?:cd|pushd|push-location|sl|set-location|chdir)$/i.test(all[i])) continue;
    const dest = all[i + 1];
    dir = resolve(dir, dest);
    bases.add(dir);
    bases.add(resolve(cwd, dest));
    if (bases.size > MAX_BASES) throw new GuardLimit();
  }
  return [...bases];
}

/** The entrypoint a shell command would run or import, or null. An error throws: the guards refuse. */
export function approvalEntryHit(cmd, cwd = process.cwd(), { bash = false } = {}) {
  const raw = String(cmd ?? "");
  if (!raw) return null;
  const { text, bodies } = scanText(raw, true, bash, cwd);
  if (!text) return null;
  const data = bodies.join("\n");
  const named = NAME_RE.exec(`${text}\n${data}`.replace(SQUASH_RE, ""));
  if (named) return named[0];
  const list = entries(cwd);
  const braces = text.match(/[^\s"'`;|&<>()=]*\{[^}\s]*\}[^\s"'`;|&<>()=]*/g) ?? [];
  // A heredoc body is never glob-expanded: only its literal paths (a copy run by path) count.
  const literal = operands(data).filter((t) => !/[*?[{]/.test(t));
  const tokens = [...braces, ...operands(text), ...literal]
    .map((t) => t.replace(/^file:\/\/\/?/i, ""))
    .filter((t) => t && !t.startsWith("-"));
  const bases = commandBases(raw, cwd);
  if (tokens.length * bases.length > MAX_LOOKUPS) throw new GuardLimit();
  const slash = (p) => p.replaceAll("\\", "/");
  for (const t of new Set(tokens)) {
    if (/[*?[{]/.test(t)) {
      let re;
      try {
        re = globRe(slash(t).replace(/^(?:\.\/)+/, ""));
      } catch {
        continue; // not a pattern the shell would expand either
      }
      // Where the shell would expand it: against each entrypoint's path from every base.
      const hit = list.find((e) =>
        [slash(e.file), ...bases.map((b) => slash(relative(b, e.file)))].some((p) => re.test(p)),
      );
      if (hit) return hit.file;
      continue;
    }
    for (const base of isAbsolute(t) ? [""] : bases) {
      const hit = fileHit(base ? resolve(base, t) : t, list);
      if (hit) return hit;
    }
  }
  return null;
}
