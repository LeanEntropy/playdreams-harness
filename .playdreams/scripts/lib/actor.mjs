// THE ACTOR — who is doing this tool call, resolved in code (agents KB §9):
//   - a payload with agent_id / agent_type -> that subagent: a registered persona (by its plain, team
//     or namespaced name, lib/roles.mjs matchRoleId) as itself, any other subagent (implementer,
//     generic, GDS workflow, dev) -> `impl`;
//   - a payload without them -> `main`;
//   - `main` with an adopted persona (ACTIVE_TRACK) -> that persona.
// Pure apart from the one marker read; never throws (an unreadable marker is "orchestrator").
import { readTrack } from "../ownership.mjs";
import { matchRoleId, trackPersonaIds } from "./roles.mjs";

export const PERSONAS = trackPersonaIds();

/** `{ actor: "main"|"impl"|<persona id>, source: "subagent"|"adopted"|"main" }`. */
export function resolveActor(payload, { root = process.cwd(), track } = {}) {
  const raw = payload?.agent_type ?? payload?.agent?.type;
  if (raw || payload?.agent_id) {
    return { actor: matchRoleId(raw, { ids: PERSONAS }) ?? "impl", source: "subagent" };
  }
  let marker = track;
  if (marker == null) {
    try {
      marker = readTrack(root);
    } catch {
      marker = "orchestrator";
    }
  }
  return PERSONAS.includes(marker)
    ? { actor: marker, source: "adopted" }
    : { actor: "main", source: "main" };
}
