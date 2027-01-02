// art-actor-gate — PreToolUse core (routed by pretool-dispatch for Bash/PowerShell/NotebookEdit and
// Write/Edit) that stamps WHO made a piece of art into the art provenance registry.
//
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (same class as art-record-guard.mjs). It gives honest
// work a correct actor without anyone remembering to set one, and stops the honest shortcut of
// naming yourself somebody else. It does NOT stop a determined adversary: a generator reached through
// a wrapper script, an alias or a variable path is not seen, and the env var it injects is plain
// text a child process could overwrite.
//
//   - Shell: a command that runs a GENERATOR_CLIS entrypoint gets the actor prefixed
//     (`export PD_ART_ACTOR='<v>'; ` for Bash, `$env:PD_ART_ACTOR='<v>'; ` for PowerShell) through
//     the dispatcher's updatedInput. A generator command that already SETS PD_ART_ACTOR is denied.
//   - Write/Edit/NotebookEdit of a media path: appends `{ path, actor, at }` to the pending-authored
//     list of the file's OWNING checkout (the nearest `.git` above it, if it is a checkout of the
//     session's repository), `path` relative to that checkout, with `checkout` = its id; a file in
//     another repository gets no claim. In a LINKED checkout the claim is also appended to the
//     home's harvest as `{ kind: "claim", … }`. A project without git records as before. Never blocks.
//   - An `mcp__playdreams__art_*` or `mcp__playdreams__char_*` tool call (all but the read-only
//     ART_UNSTAMPED_TOOLS / CHAR_UNSTAMPED_TOOLS, which the settings matchers do not route here): the actor is stamped onto the tool input as `pd_actor`
//     through updatedInput, REPLACING any value the call carried. The server records it (with
//     "via chat by <login>" when the call answers a live chat_id; playdreams-mcp/art-actor.mjs).
// The actor: `agent:<agent_type>` for a dispatched subagent, `persona:<track>` for an adopted persona
// (the ownership track marker), else `orchestrator`. Pure string work plus at most one small append;
// never spawns. The dispatcher's per-core try/catch makes any throw here fail open.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { registryPaths } from "../scripts/art-registry.mjs";
import { isMediaPath, toRepoRel } from "../scripts/art-registry-media.mjs";
import { GENERATOR_CLIS } from "../scripts/art-registry-record.mjs";
import { projectIdentity } from "../scripts/lib/art-project.mjs";
import { readTrack } from "../scripts/ownership.mjs";

const SHELLS = new Set(["Bash", "PowerShell"]);
export const ART_TOOL_RE = /^mcp__playdreams__(?:art|char)_[a-z_]+$/;
/**
 * Art tools whose server handler never reads the actor (read-only registry queries). The settings
 * PreToolUse matchers leave them out, so a gallery read pays no hook process; a test pins both
 * matchers to this list and checks these handlers never call actorFor.
 */
export const ART_UNSTAMPED_TOOLS = Object.freeze(["art_list", "art_show", "art_lineage"]);
/** The char_ tools whose handler never reads the actor (the read-only ones); same rule as above. */
export const CHAR_UNSTAMPED_TOOLS = Object.freeze([
  "char_extensions",
  "char_list",
  "char_show",
  "char_lineage",
  "char_validate",
  "char_face_info",
  "char_job_status",
  "char_request_status",
  "char_sketchfab_search",
]);
const UNSTAMPED = new Set(
  [...ART_UNSTAMPED_TOOLS, ...CHAR_UNSTAMPED_TOOLS].map((n) => `mcp__playdreams__${n}`),
);
/** An art or char tool whose call carries the actor stamp (never a read-only one). */
export const isArtTool = (name) =>
  typeof name === "string" && ART_TOOL_RE.test(name) && !UNSTAMPED.has(name);
// The field playdreams-mcp/art-actor.mjs reads (its STAMP_FIELD); literal so this hook stays cheap.
const STAMP_FIELD = "pd_actor";
const WRITERS = new Set(["Write", "Edit", "NotebookEdit"]);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A generator entrypoint named as a path segment or word: `…/jen-generate-cli.mjs`, `jen-generate-cli`.
// `jen-generate-cli.test.mjs` is not one (the stem must not continue with `.` or a word char).
// budget.mjs too (full name only): a budget request records the stamped actor as who FILED it.
const STEMS = [...GENERATOR_CLIS.map((c) => `${esc(c.replace(/\.mjs$/, ""))}(?:\\.mjs)?`)];
const GENERATOR_RE = new RegExp(
  `(?:^|[\\s"'\`/\\\\=])(?:${[...STEMS, "budget\\.mjs"].join("|")})(?![\\w.-])`,
  "i",
);
// Setting the variable in the same command: POSIX assignment/export, PowerShell $env:, cmd `set`.
const SETS_ACTOR_RE =
  /(?:\$env:PD_ART_ACTOR\s*=|(?:^|[\s;&|(])(?:export\s+|set\s+)?PD_ART_ACTOR\s*=|\[Environment\]::SetEnvironmentVariable\(\s*["']PD_ART_ACTOR)/i;

export const runsGenerator = (command) => typeof command === "string" && GENERATOR_RE.test(command);
export const setsActor = (command) => typeof command === "string" && SETS_ACTOR_RE.test(command);

/** Reduce an actor to characters that cannot leave a single-quoted shell string. */
export function sanitizeActor(v) {
  const s = String(v ?? "")
    .replace(/[^A-Za-z0-9_.:@-]/g, "-")
    .slice(0, 64);
  return s || "orchestrator";
}

/** The actor for this tool call, unsanitised. */
export function actorFor(payload, { root = "." } = {}) {
  const agent = payload?.agent_type ?? payload?.subagent_type ?? payload?.agent?.type;
  if (typeof agent === "string" && agent.trim()) return `agent:${agent.trim()}`;
  const track = readTrack(root);
  return track && track !== "orchestrator" ? `persona:${track}` : "orchestrator";
}

export const actorPrefix = (tool, actor) =>
  tool === "PowerShell"
    ? `$env:PD_ART_ACTOR='${sanitizeActor(actor)}'; `
    : `export PD_ART_ACTOR='${sanitizeActor(actor)}'; `;

export const FORGERY_REASON =
  "BLOCKED (art-actor): this command runs an art generator and sets PD_ART_ACTOR itself. The actor " +
  "is stamped by the harness from who is running (agent, persona or orchestrator), never chosen by " +
  "the command — drop the PD_ART_ACTOR assignment and run the generator as-is.";

const rootOf = (payload, root) =>
  root ?? (process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd());

const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);

/**
 * The checkout that owns `abs`: { root, checkout } — the session root itself (checkout null) in a
 * project without git; else the nearest directory above `abs` holding `.git`, when it is a checkout
 * of the session's repository; null otherwise (another repository: no claim). Spawn-free.
 */
export function owningCheckout(root, abs) {
  const session = projectIdentity(root);
  if (!session.git) return { root, checkout: null };
  let cur = dirname(abs);
  while (!existsSync(join(cur, ".git"))) {
    if (dirname(cur) === cur) return null;
    cur = dirname(cur);
  }
  const id = projectIdentity(cur);
  if (!id.git || fold(id.commonDir) !== fold(session.commonDir)) return null;
  return { root: cur, checkout: id.launchCheckoutId, home: session.home };
}

// The home's provenance harvest (art-provenance-harvest.mjs harvestPath), spelled out here so the
// hook loads no more modules than it did.
const harvestFile = (home) => join(registryPaths(home).dir, "checkouts", "harvest.jsonl");

function recordAuthored(payload, root) {
  const p = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
  if (typeof p !== "string" || !isMediaPath(p)) return;
  const abs = resolve(root, p);
  const owner = owningCheckout(root, abs);
  if (!owner) return; // another repository's file: not this project's to claim
  let rel;
  try {
    rel = toRepoRel(owner.root, abs);
  } catch {
    return; // outside the repo: nothing to register
  }
  const line = {
    path: rel,
    actor: sanitizeActor(actorFor(payload, { root })),
    at: new Date().toISOString(),
    ...(owner.checkout ? { checkout: owner.checkout } : {}),
  };
  const target = registryPaths(owner.root).pendingAuthored;
  mkdirSync(dirname(target), { recursive: true });
  appendFileSync(target, `${JSON.stringify(line)}\n`);
  // A linked checkout's file: the claim also goes to the home's harvest, so it survives the
  // worktree and is adopted when the file reaches the primary tree (plan 2026-11-18 §9.5.2).
  if (owner.checkout && owner.checkout !== "w-main" && owner.home) {
    const harvest = harvestFile(owner.home);
    mkdirSync(dirname(harvest), { recursive: true });
    appendFileSync(harvest, `${JSON.stringify({ kind: "claim", ...line })}\n`);
  }
}

export function decide(payload, { root } = {}) {
  const tool = payload?.tool_name;
  const r = rootOf(payload, root);
  if (SHELLS.has(tool)) {
    const command = payload?.tool_input?.command;
    if (!runsGenerator(command)) return { block: false };
    if (setsActor(command)) return { block: true, reason: FORGERY_REASON };
    const updatedInput = {
      ...payload.tool_input,
      command: `${actorPrefix(tool, actorFor(payload, { root: r }))}${command}`,
    };
    return { block: false, updatedInput };
  }
  if (isArtTool(tool)) {
    const ti = payload?.tool_input;
    const input = ti && typeof ti === "object" && !Array.isArray(ti) ? ti : {};
    const stamp = sanitizeActor(actorFor(payload, { root: r }));
    return { block: false, updatedInput: { ...input, [STAMP_FIELD]: stamp } };
  }
  if (WRITERS.has(tool)) {
    try {
      recordAuthored(payload, r);
    } catch (err) {
      process.stderr.write(
        `[art-actor-gate] pending-authored not recorded: ${err?.message ?? err}\n`,
      );
    }
  }
  return { block: false };
}
