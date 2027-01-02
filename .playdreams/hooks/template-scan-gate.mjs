import { existsSync } from "node:fs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { ownerEnvValues } from "../scripts/lib/owner-env.mjs";
import { loadState, saveState, stampTemplateScan } from "../scripts/scope-state.mjs";

export const TEMPLATE_SCAN_ENV = "PLAYDREAMS_TEMPLATE_SCAN";

// Template-first hard gate. Blocks the FIRST creation of new game code
// (.gd / .tscn) until the project has recorded a code-template scan in
// scope-state. This is the enforcement that was missing: the harness shipped a
// full template library + a matching index but nothing made it look, so it
// rebuilt an existing template (mahjong) from scratch. The gate intercepts at the
// exact moment that happens — authoring the first from-scratch script — and is
// lane- and dispatch-path-agnostic (catches /execute-plan dispatches and the
// orchestrator writing directly). One stamp unlocks it for the project's lifetime.

// Game-code extensions across supported engines: Godot (.gd/.tscn), Unity (.cs/.unity).
const CODE_EXT = /\.(gd|tscn|cs|unity)$/i;
// Engines with a hosted template catalog — only these are gated.
const GATED_ENGINES = new Set(["godot", "unity"]);

export const REASON = [
  "Template scan not recorded — refusing to author new game code from scratch.",
  "An available code template may already cover this genre (e.g. mahjong-solitaire for a mahjong game).",
  '  1. Find one:  node .playdreams/scripts/match-template.mjs "<genre / core mechanic>"',
  "  2a. Use it:   node .playdreams/scripts/apply-template.mjs <template-id>   (clones it in + stamps the scan)",
  '  2b. None fits: node .playdreams/scripts/match-template.mjs "<title / core mechanic>" --record-none',
  "  If any template matches but seems unsuitable, STOP and ask the user whether to skip it.",
  "  Only the user skips the scan: the Skip button in Art Studio Settings (Owner controls), or",
  "  PLAYDREAMS_TEMPLATE_SCAN=skip in .env, or a `!` command (_workflow-detail.md).",
  "Retry the write once the scan is recorded.",
].join("\n");

// fileExists, envSkip and stamp are injected for testing. Returns { block, reason }.
export function decide(
  payload,
  getState = loadState,
  fileExists = existsSync,
  envSkip = ownerTemplateSkip,
  stamp = stampOwnerSkip,
) {
  const fp = (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/");
  if (!CODE_EXT.test(fp)) return { block: false }; // not game code
  // Harness internals (incl. the templates themselves) are never gated.
  if (fp.startsWith(".playdreams/") || fp.includes("/.playdreams/")) return { block: false };
  // Test files (GUT/unit) aren't from-scratch game code.
  if (/(^|\/)tests?\//.test(fp)) return { block: false };
  // Editing/extending an existing file is fine — the gate only catches the NEW
  // from-scratch file (build-on-template writes land on files that exist).
  if (fileExists(fp)) return { block: false };

  const s = getState();
  if (!s) return { block: false }; // no project state yet
  if (!GATED_ENGINES.has(s.engine?.engine ?? "godot")) return { block: false }; // no template catalog for this engine
  const scan = s.templateScan?.status ?? "pending"; // absent reads as pending
  if (scan !== "pending") return { block: false }; // already decided
  // The OWNER's skip in their own env file (PLAYDREAMS_TEMPLATE_SCAN=skip; never the process env,
  // which an agent can set): stamped once as skipped-by-user, the same record as the Studio button.
  if (envSkip()) {
    stamp(s);
    return { block: false };
  }
  return { block: true, reason: REASON };
}

/** True when the owner's env file says PLAYDREAMS_TEMPLATE_SCAN=skip. */
export function ownerTemplateSkip(root = process.env.HARNESS_PROJECT_DIR || process.cwd()) {
  const v = ownerEnvValues(root, [TEMPLATE_SCAN_ENV])[TEMPLATE_SCAN_ENV];
  return /^skip(ped)?$/i.test(String(v ?? "").trim());
}

function stampOwnerSkip(s) {
  try {
    const note = `${TEMPLATE_SCAN_ENV}=skip in the owner's env file`;
    saveState(stampTemplateScan(s, { status: "skipped-by-user", notes: note }));
  } catch {
    /* best effort: the write still passes on the owner's skip */
  }
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) process.exit(0);
  await logHookGateBlock(
    "template-scan",
    (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"),
  );
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
