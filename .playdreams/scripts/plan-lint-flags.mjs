// plan-lint-flags — rule `new-flag-taken` (insights A17): a plan proposed `telemetry-report --usage`
// as a NEW flag while the CLI already had it; the implementer would have bolted a second meaning
// onto a live flag. Decidable, so it is code.
//
// The syntax it recognises, deliberately narrow (a plan opts in by wording, nothing is guessed):
//   a NON-fenced line containing "new flag" / "new flags" (any case), and on it an inline code span
//   `` `[node ][path/]<cli>[.mjs] --flag [--flag2 …]` ``. Every `--flag` in that span is a claim
//   that <cli> does not have that flag yet. Spans on other lines, fenced code and CLIs that are not
//   harness entrypoints are never judged.
//
// "Already has" = the flag is in the CLI's key-flag column of scripts-index.md OR appears as a
// literal `--flag` in its source (<cli>.mjs or its <cli>-cli.mjs half). The index column lists only
// KEY flags — telemetry-report's row shows `--by` and not `--usage` — so the index alone would have
// missed the very case this rule exists for.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NEW_FLAG_LINE_RE = /\bnew (?:cli )?flags?\b/i;
const CLI_RE = /^(?:[\w.-]+\/)*([a-z][a-z0-9-]*)(\.mjs)?$/;
const FLAG_RE = /^(--[a-z][\w-]*)(?:=.*)?$/;

export function newFlagClaims(text) {
  const claims = [];
  let inFence = false;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !NEW_FLAG_LINE_RE.test(line)) continue;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const tokens = m[1].trim().split(/\s+/);
      if (tokens[0] === "node") tokens.shift();
      const cli = CLI_RE.exec((tokens.shift() ?? "").replace(/\\/g, "/"));
      if (!cli) continue;
      for (const t of tokens) {
        const f = FLAG_RE.exec(t);
        if (f) claims.push({ cli: `${cli[1]}.mjs`, flag: f[1], line: i + 1 });
      }
    }
  }
  return claims;
}

// cliFlags(name) -> Set of the flags the CLI already has, or null when it is not a harness CLI.
export function takenFlags(text, cliFlags) {
  const out = [];
  for (const c of newFlagClaims(text)) {
    const have = cliFlags(c.cli);
    if (!have?.has(c.flag)) continue;
    out.push({
      rule: "new-flag-taken",
      line: c.line,
      path: `.playdreams/scripts/${c.cli}`,
      blocking: true,
      message: `plan calls ${c.flag} a new flag, but ${c.cli} already has ${c.flag} (scripts-index.md / its source) — pick an unused name or describe the change to the existing flag`,
    });
  }
  return out;
}

// The real lookup over a checkout: scripts-index.json names the entrypoints, scripts-index.md
// carries the key-flag column, the source carries the rest.
export function cliFlagsFromRepo(root) {
  const ext = join(root, ".playdreams", "agent-extensions");
  const scripts = join(root, ".playdreams", "scripts");
  let entries = [];
  let md = "";
  try {
    entries = JSON.parse(readFileSync(join(ext, "scripts-index.json"), "utf8")).entrypoints ?? [];
    md = readFileSync(join(ext, "scripts-index.md"), "utf8");
  } catch {
    return () => null;
  }
  const byBase = new Map(entries.map((e) => [e.split("/").pop(), e]));
  return (name) => {
    const rel = byBase.get(name);
    if (!rel) return null;
    const flags = new Set();
    const row = md.split(/\r?\n/).find((l) => l.startsWith(`| \`${rel}\` |`));
    for (const f of row
      ?.split("|")
      .at(-2)
      ?.matchAll(/`(--[\w-]+)`/g) ?? [])
      flags.add(f[1]);
    for (const file of [rel, rel.replace(/\.mjs$/, "-cli.mjs")]) {
      const abs = join(scripts, file);
      if (!existsSync(abs)) continue;
      for (const f of readFileSync(abs, "utf8").matchAll(/(?<![\w-])(--[a-z][\w-]*)/g))
        flags.add(f[1]);
    }
    return flags;
  };
}
