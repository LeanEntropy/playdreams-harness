/**
 * PreToolUse: a RAW full-suite invocation from an agent's Bash call routes through the runner.
 *
 * THE PROBLEM. The full suite is 182 s. A measured 27-minute session ran it four times: two
 * implementing subagents each ran it to check their own change, the push hook ran it again on the
 * same content, and ~12 of those 27 minutes were tests. The harness's own test runner gives the
 * cheap answer (the related subset) and the exact one (`--full --commit <sha>`, isolated and
 * stamped), and logs every run so redundancy is MEASURABLE rather than anecdotal. A raw `npm test`
 * typed into a Bash call bypasses both: three minutes nobody counts.
 *
 * WHAT IS DENIED: a command whose first tokens are `npm test`, `npm run test`, or `node --test`
 * carrying one of package.json's own suite globs. Nothing else. The matcher is token-exact on the
 * START of a command segment, so `git commit -m "… npm test …"`, a quoted mention, and a targeted
 * `node --test path/to/one.test.mjs` all pass. Running one file directly is the right thing to do
 * while iterating and is never blocked.
 *
 * THIS GATE FAILS OPEN, ON PURPOSE. It REDIRECTS; it does not protect a state. A false block on a
 * test command costs more than an unlogged run, so anything it cannot read confidently is allowed:
 * a project that is not the harness clone (inHarnessRepo), an unreadable package.json, an
 * unparseable command. It is also inert in a game project by that same check — the hook ships, and
 * ships doing nothing there.
 *
 * ON THE RUNNER PATH BELOW: ship-boundary.test.mjs forbids a shipped file from CONTAINING the
 * dev-directory prefix as a path, because such a pointer dangles in a game project. This gate returns
 * before its message can be built unless inHarnessRepo() is true, so the path is only ever rendered
 * where it exists; it is composed from a no-slash token, which is the idiom that guard's own
 * comment documents.
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Never throws.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { inHarnessRepo } from "../scripts/paths.mjs";
import { lex } from "./stash-scope-gate.mjs";

const RUNNER = ["harness-dev", "scripts", "test-run.mjs"].join("/");

// `npm`, `npm.cmd`, or any path ending in either — quotes are already removed by the lexer.
function isNpm(token) {
  const t = String(token).toLowerCase().replaceAll("\\", "/");
  const leaf = t.slice(t.lastIndexOf("/") + 1);
  return leaf === "npm" || leaf === "npm.cmd" || leaf === "npm.exe";
}

function isNode(token) {
  const t = String(token).toLowerCase().replaceAll("\\", "/");
  const leaf = t.slice(t.lastIndexOf("/") + 1);
  return leaf === "node" || leaf === "node.exe";
}

/** The glob arguments package.json's own `test` script passes to `node --test`. */
export function suiteGlobs(root) {
  try {
    const script = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.test ?? "";
    const toks = lex(script)[0] ?? [];
    if (!isNode(toks[0]) || !toks.includes("--test")) return [];
    return toks.slice(toks.indexOf("--test") + 1).filter((t) => !t.startsWith("-"));
  } catch {
    return [];
  }
}

/** "npm" | "node" | null — which raw spelling of the whole suite this segment is, if any. */
export function suiteInvocation(tokens, globs) {
  const t = Array.isArray(tokens) ? tokens : [];
  let i = 0;
  while (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++; // FOO=bar npm test
  if (i >= t.length) return null;
  const head = t[i];
  const rest = t.slice(i + 1);
  if (isNpm(head)) {
    if (rest[0] === "test") return "npm";
    if (rest[0] === "run" && rest[1] === "test") return "npm";
    return null;
  }
  if (isNode(head) && rest.includes("--test")) {
    return rest.some((a) => globs.includes(a)) ? "node" : null;
  }
  return null;
}

const DENY = [
  "BLOCKED (test routing): this runs the WHOLE suite — 182 s, and nothing counts it.",
  "  Use the runner instead:",
  `      node ${RUNNER}            the related subset (fast feedback)`,
  `      node ${RUNNER} --full     the whole suite, logged`,
  `      node ${RUNNER} --full --commit HEAD   the push verdict, early`,
  "  Running ONE file is never blocked: `node --test .playdreams/scripts/<x>.test.mjs`.",
  "  Why: a measured session ran the full suite four times — two subagents checking their own",
  "  change, then the push hook on the same content. The subset answers the first question in",
  "  seconds; the push gate answers the real one, once, on the commit it is about to push.",
].join("\n");

export function decide(payload, root = process.cwd()) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !cmd.includes("test")) return { block: false }; // cheap reject
  // Harness repo only. Everywhere else this hook is inert — it ships, and ships doing nothing. A clone
  // of the public repo has no runner, so `npm test` is the right command there.
  if (!inHarnessRepo(root) || !existsSync(join(root, RUNNER))) return { block: false };
  const globs = suiteGlobs(root);
  for (const segment of lex(cmd)) {
    if (suiteInvocation(segment, globs)) return { block: true, reason: DENY };
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
