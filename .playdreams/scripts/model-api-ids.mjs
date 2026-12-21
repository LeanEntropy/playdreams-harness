// THE EXTERNAL (CODEX) REVIEW MODEL DATA — a LOADER, with no literals. The family table (built in,
// lib/codex-families.mjs, extendable in `models.codex.families` of .playdreams/tool-compat.json)
// and the old default the migration seeds from are policy data, so a new model needs no code
// release: every Codex model is approved and reviews at its family's tier. model-hardcode.test.mjs
// fails on a model-id literal here.
//
// The harness runs INSIDE Claude Code, so no script here calls an Anthropic model. The Codex CLI is
// another provider's process with its own auth, chosen for cross-provider review INDEPENDENCE.
// What runs is the project's ACCEPTED selection (lib/codex-models.mjs), never these maps directly.
import { fileURLToPath } from "node:url";
import { loadModelsPolicy } from "./lib/codex-models.mjs";

const HARNESS_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The models policy for `root` (default: this harness checkout). */
export const loadCodexModels = (root = HARNESS_ROOT) => loadModelsPolicy(root);

const bundled = loadCodexModels();
/** Family token -> the harness tier its models review at (opus and fable are peers). */
export const CODEX_FAMILY_TIERS = Object.freeze(
  Object.fromEntries(Object.entries(bundled.families).map(([f, e]) => [f, e.tier])),
);
/** The model the pre-selection wrapper ran by default; the migration's fallback seed. */
export const DEFAULT_CODEX_REVIEW_MODEL = bundled.priorDefault;
