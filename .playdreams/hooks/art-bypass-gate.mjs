// art-bypass-gate — PreToolUse core (Bash/PowerShell via pretool-dispatch) that DENIES a raw shell,
// inline-interpreter or non-harness-script call to a paid generation host (bypass-rules.mjs
// detectBypass). Such a call skips the cost ledger, the budget gate and the provenance registry.
// It also denies the studio bypasses (detectStudioBypass): an agent running jen-generate-cli.mjs
// directly (the studio spawns it as a child, which this hook never sees), a `node -e` line calling
// the generator's paid functions, and an art-gen command
// carrying its own --approve-usd (a caller approving its own spend).
//
// THIS IS A HINT, NOT A TRUST BOUNDARY (same class as art-record-guard.mjs): the spending cap is
// enforced inside the generator (generator-spend.mjs), whatever route calls it. This hook catches the
// honest shortcut — a curl to the API, a `node -e` fetch, a hand-written script next to the game.
// It cannot see a host assembled at runtime, a script that imports the call from another module,
// a binary, or work in an external terminal (detectBypass's header lists every blind spot).
//
// `artRegistry.bypass: "warn"` in .playdreams/config.json downgrades the deny to the insight-only
// `bypass-observer` core that runs after this one. Never spawns; reads at most the config and the
// one referenced script (detectBypass's capped read).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ART_GEN_CMD,
  detectBypass,
  detectStudioBypass,
  studioEquivalent,
} from "../scripts/bypass-rules.mjs";

const SHELLS = new Set(["Bash", "PowerShell"]);
const ART_GEN = "`node .playdreams/scripts/art-gen.mjs`";
const FLOW =
  "it records every run and needs no open studio; a job at or below the approval threshold runs " +
  "headless, and one above it answers APPROVAL_REQUIRED with an id (ask the human: they type " +
  "`approve spend <id>` in the chat or approve the studio card, then you retry with " +
  "`--approval-request <id>`)";
const WARN_NOTE =
  'the project owner can set `artRegistry.bypass: "warn"` in .playdreams/config.json to allow it.';

export function bypassMode(root) {
  try {
    const cfg = JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));
    return cfg?.artRegistry?.bypass === "warn" ? "warn" : "deny";
  } catch {
    return "deny";
  }
}

export function denyReason(hits) {
  const providers = [...new Set(hits.map((h) => h.provider))].join(", ");
  return (
    `BLOCKED (art-bypass): this command calls the paid ${providers} generation API outside the ` +
    `harness, so its spend and provenance are never recorded. Generate through the studio or ${ART_GEN} ` +
    `(${FLOW}). If neither can do this job, that is a harness gap — say so; ${WARN_NOTE}`
  );
}

export function studioDenyReason(kinds, command) {
  if (kinds.includes("self-approval"))
    return (
      "BLOCKED (art-bypass): this art-gen command carries --approve-usd, but a caller may not " +
      "approve its own spend (SELF_APPROVAL): only the artist's Approve in the studio, or a human " +
      `terminal, is consent. Run ${ART_GEN} without --approve-usd: ${FLOW}. ${WARN_NOTE}`
    );
  if (!kinds.includes("direct-cli"))
    return (
      "BLOCKED (art-bypass): this command imports the image generator and calls it from its own " +
      "code, so the run is not recorded in the studio. Run instead:\n" +
      `  ${ART_GEN_CMD} --prompt "<what to draw>" --out <path.png>\n` +
      `(price it first with \`quote\`, same flags; several images: \`--batch <file.json>\`)\n${FLOW}. ${WARN_NOTE}`
    );
  const same = studioEquivalent(command) ?? ART_GEN_CMD;
  return (
    "BLOCKED (art-bypass): this command runs the generator CLI directly, so the run is not " +
    "recorded (no stored plan, no Images-page record, no budget check). art-gen takes every one " +
    `of its flags under the same name; run instead:\n  ${same}\n${FLOW}. ${WARN_NOTE}`
  );
}

function found(detect) {
  try {
    return detect();
  } catch (e) {
    console.error(`[art-bypass] a check failed (${e.message}); the others still ran`);
    return [];
  }
}

export function decide(payload, { root } = {}) {
  if (!SHELLS.has(payload?.tool_name)) return { block: false };
  const r = root ?? (process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd());
  const command = payload?.tool_input?.command;
  // Each detector alone: one that throws must not hide what the other found.
  const studio = found(() => detectStudioBypass(command));
  const hits = found(() => detectBypass(command, { cwd: payload?.cwd || r }));
  if (!hits.length && !studio.length) return { block: false };
  if (bypassMode(r) === "warn") return { block: false };
  return {
    block: true,
    reason: studio.length ? studioDenyReason(studio, command) : denyReason(hits),
  };
}
