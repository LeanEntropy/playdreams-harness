// cli-help — the `--help` / `-h` contract for every agent-invocable CLI (insights A01): usage on
// stdout, exit 0, and NOTHING else — no file written, no ledger stamped, no child spawned. Field
// reports had `--help` start a real Android export and overwrite tracked artifacts.
//
// It runs from the script-run stamp (`import "./lib/script-run.mjs";`, the first import of every
// stamped CLI), so it fires before any other import or the script body. The pipeline-wrapped CLIs
// carry no stamp; their first import is `import "./lib/help-gate.mjs";`, which calls exitOnHelp().
//
// A script that answers `--help` itself keeps doing so (its usage is better than a header dump):
// its source, or its `-cli.mjs` driver's, names the token in quotes or uses lib/runner-cli.mjs.
// Otherwise the usage printed is the script's own header comment. Only argv before a `--` counts —
// what follows belongs to a forwarded command (env-run, mcp-env-launch).
// Node builtins only: the stamp is loaded by hooks on every tool call and must stay cheap.
import { readFileSync, writeSync } from "node:fs";
import nodePath from "node:path";

const { argv: ARGV } = process; // destructured: this module is not a CLI (scripts-index keys on that token)

export const helpRequested = (args) => {
  const end = args.indexOf("--");
  const own = end === -1 ? args : args.slice(0, end);
  return own.includes("--help") || own.includes("-h");
};

const OWN_HELP = /(["'])(?:--help|-h)\1|runner-cli\.mjs/;

export function ownsHelp(src, readDriver = () => "") {
  if (OWN_HELP.test(src)) return true;
  const driver = String(src).match(/import\("\.\/([\w-]+-cli\.mjs)"\)/)?.[1];
  return driver ? OWN_HELP.test(readDriver(driver)) : false;
}

const STAMP = /^import "(?:\.\.?\/)+(?:lib\/)?script-run\.mjs";$/;

// The first comment block in the script's opening lines (imports before it are skipped), verbatim.
export function headerUsage(src) {
  const block = [];
  let inStar = false;
  for (const raw of String(src).split(/\r?\n/).slice(0, 60)) {
    const t = raw.trim();
    if (inStar) {
      block.push(t.replace(/\*+\/$/, "").replace(/^\*\s?/, ""));
      if (t.includes("*/")) break;
      continue;
    }
    if (t.startsWith("//")) {
      block.push(t.replace(/^\/\/\s?/, ""));
      continue;
    }
    if (t.startsWith("/*")) {
      inStar = !t.includes("*/");
      block.push(t.replace(/^\/\*+\s?/, "").replace(/\*+\/$/, ""));
      if (!inStar) break;
      continue;
    }
    if (block.length) break;
    if (t === "" || t.startsWith("#!") || STAMP.test(t) || /^import\s/.test(t)) continue;
    break;
  }
  while (block.length && !block[block.length - 1].trim()) block.pop();
  return block.join("\n").trim();
}

// The process entry as an absolute, forward-slash path when it is a harness CLI, else null.
// Resolved first: argv[1] is absolute under a plain `node <path>`, but a caller can hand a
// relative one in (`node .playdreams/scripts/x.mjs`, either slash style).
export function harnessEntry(raw) {
  if (!raw) return null;
  const abs = nodePath.resolve(String(raw)).replaceAll("\\", "/");
  return /\/\.playdreams\/scripts\/.+\.mjs$/i.test(abs) && !/\.test\.mjs$/i.test(abs) ? abs : null;
}

// Returns without effect unless the entry is a harness CLI, help was asked for (before any `--`)
// and the script does not answer it itself. Exits 0 after a synchronous write.
export function exitOnHelp(raw = ARGV[1], args = ARGV.slice(2)) {
  const entry = harnessEntry(raw);
  if (!entry || !helpRequested(args)) return;
  let src;
  try {
    src = readFileSync(entry, "utf8");
  } catch {
    return;
  }
  const dir = nodePath.dirname(entry);
  const readDriver = (name) => {
    try {
      return readFileSync(nodePath.join(dir, name), "utf8");
    } catch {
      return "";
    }
  };
  if (ownsHelp(src, readDriver)) return;
  const rel = entry.replace(/^.*\/\.playdreams\/scripts\//, "");
  const header = headerUsage(src) || "(no header comment — read the script source)";
  writeSync(1, `usage: node .playdreams/scripts/${rel} [options]\n\n${header}\n`);
  process.exit(0);
}
