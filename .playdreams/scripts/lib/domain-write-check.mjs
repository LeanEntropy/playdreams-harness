// THE WRITE POINT of domain-routing detection (agents KB §9) — one `checks` entry in
// pretool-dispatch.mjs (PreToolUse Write|Edit). ADVISORY: it always returns `{ block: false }`.
//
// It records one `domain-route` event when:
//   - the target classifies (ownership.mjs classifyPath) to a persona and the actor is the main
//     session or an implementer — i.e. not that owner; or
//   - the target classifies to `dev` and the actor is the main session (engineering done inline
//     instead of dispatched).
// Persona actors (adopted or dispatched) and the `dev` track are left alone: ownership-guard already
// blocks their cross-partition writes, so reporting them too would double-count. Silent when the
// last user message carries an explicit override ("do it yourself", "skip Jen"). Only a firing
// write reads the transcript tail, so the common path costs one path classification.
import { isAbsolute, relative, resolve } from "node:path";
import { gameDirRel, readConfig } from "../game-dir.mjs";
import { classifyPath } from "../ownership.mjs";
import { resolveActor } from "./actor.mjs";
import { OVERRIDE_RE } from "./domain-classifier.mjs";
import { recordRoute } from "./domain-route.mjs";
import { domainOwner } from "./roles-derive.mjs";
import { readTurn } from "./turn-tail.mjs";

const OWNED = Object.fromEntries(
  Object.entries(domainOwner(undefined, { personasOnly: true })).map(([d, o]) => [o, d]),
);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const hookRoot = (payload) => process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();

/** `{ domain, owner }` the write lands in for this actor, or null when it is not a miss. */
export function writeMiss(cls, actor, rawAgentType) {
  if (OWNED[cls]) {
    if (actor !== "main" && actor !== "impl") return null; // a persona: ownership-guard's call
    if (String(rawAgentType ?? "").toLowerCase() === "dev") return null; // the dev track, ditto
    return { domain: OWNED[cls], owner: cls };
  }
  if (cls === "dev" && actor === "main") return { domain: "engineering", owner: "engineering" };
  return null;
}

/** The pure-ish decision: never blocks; `route` is the recorded event data when it fired. */
export function decide(payload, opts = {}) {
  try {
    if (!WRITE_TOOLS.has(payload?.tool_name)) return { block: false };
    const ti = payload.tool_input ?? {};
    const file = ti.file_path ?? ti.notebook_path;
    if (typeof file !== "string" || !file) return { block: false };
    const root = opts.root ?? hookRoot(payload);
    const rel = relative(root, isAbsolute(file) ? resolve(file) : resolve(root, file)).replaceAll(
      "\\",
      "/",
    );
    if (!rel || rel.startsWith("../") || rel === ".." || isAbsolute(rel)) return { block: false };
    const gameDir = opts.gameDir ?? gameDirRel(readConfig(root));
    const cls = classifyPath(rel, gameDir);
    if (cls === "shared") return { block: false };
    const { actor } = resolveActor(payload, { root, track: opts.track });
    const miss = writeMiss(cls, actor, payload.agent_type ?? payload.agent?.type);
    if (!miss) return { block: false };
    const userText = (opts.readUserText ?? (() => readTurn(payload.transcript_path).userText))();
    if (OVERRIDE_RE.test(userText ?? "")) return { block: false };
    const route = recordRoute(
      { point: "write", ...miss, actor },
      {
        root,
        session: String(payload.session_id ?? ""),
        ...(opts.append ? { append: opts.append } : {}),
      },
    );
    return { block: false, route };
  } catch {
    return { block: false }; // advisory: any failure is silence
  }
}
