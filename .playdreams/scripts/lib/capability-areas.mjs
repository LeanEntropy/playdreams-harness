// Capability reporting: the harness areas a change set belongs to, and the files that are never
// members of one. Pure. Area rules are matched on the repo-relative path, first match wins; patterns
// without a root are relative to .playdreams/, a single * stays inside one path segment and ** spans
// segments. Plan: the 2026-11-20 capability-reporting plan (maintainer repo) sections 5, 6.1, 6.3.
import { SEED_IF_ABSENT } from "../install-into.mjs";

export const AREAS = Object.freeze([
  "art-studio",
  "sprites",
  "export",
  "hooks",
  "companion",
  "mcp",
  "gates",
  "other",
]);

const RULES = [
  [
    "sprites",
    [
      "scripts/sprite-studio*",
      "scripts/sprite-studio-assets/**",
      "scripts/jen-frames-*",
      "scripts/jen-video-to-frames*",
    ],
  ],
  [
    "art-studio",
    [
      "scripts/art-*",
      "scripts/studio-*",
      "scripts/jen-*",
      "scripts/playdreams-mcp/actions-art*",
      "scripts/playdreams-mcp/actions-studio*",
    ],
  ],
  [
    "export",
    [
      "scripts/export-*",
      "scripts/store-*",
      "scripts/verify-manifest*",
      "scripts/audit-package*",
      "scripts/local-launch-smoke*",
      "scripts/marketing-shots*",
    ],
  ],
  [
    "gates",
    [
      "hooks/*-gate*",
      "scripts/verdict*",
      "scripts/verify-*",
      "scripts/run-smoke*",
      "scripts/run-capture*",
      "scripts/run-perf*",
    ],
  ],
  ["hooks", ["hooks/**"]],
  ["companion", ["scripts/companion*", "scripts/*-companion*"]],
  [
    "mcp",
    [
      "scripts/mcp-*",
      "scripts/playdreams-mcp/**",
      "mcp-base.json",
      "mcp-user.json",
      "engines/*/mcp.json",
    ],
  ],
];

const globRe = (glob) =>
  new RegExp(
    `^${glob
      .split(/(\*\*|\*)/)
      .map((p) =>
        p === "**" ? ".*" : p === "*" ? "[^/]*" : p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("")}$`,
  );

const COMPILED = RULES.map(([area, globs]) => [area, globs.map(globRe)]);
const ROOT = ".playdreams/";
const norm = (rel) => String(rel).replaceAll("\\", "/");

/** The area of a repo-relative path (section 6.3); anything unmatched is "other". */
export function areaOf(rel) {
  const p = norm(rel);
  if (!p.startsWith(ROOT)) return "other";
  const inner = p.slice(ROOT.length);
  for (const [area, res] of COMPILED) if (res.some((re) => re.test(inner))) return area;
  return "other";
}

const GENERATED = new Set([
  "tests/visual/manifest.json", // the project's own capture list
  ".playdreams/agent-extensions/scripts-index.md",
  ".playdreams/agent-extensions/scripts-index.json",
]);
const SIDECAR = /(\.harness-new|\.bak|\.orig|\.rej|~)$/;
const JUNK_DIRS = new Set(["node_modules", "__pycache__"]);

/** Section 6.1 exclusions: project seeds, generated files, sidecars and leftovers, junk. */
export function isNeverMember(rel) {
  const p = norm(rel);
  if (SEED_IF_ABSENT.has(p) || GENERATED.has(p) || SIDECAR.test(p)) return true;
  const parts = p.split("/");
  return parts.at(-1) === ".DS_Store" || parts.some((s) => JUNK_DIRS.has(s));
}
