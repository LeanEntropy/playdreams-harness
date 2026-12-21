// A link's studio role, decided by the host at register time from the dedicated Jen session's state
// (lib/studio-jen-state.mjs) — never from what a link says about itself.
//   "jen"          — the link presents the launch credential (PLAYDREAMS_STUDIO_LAUNCH, which only the
//                    harness-launched claude and its MCP server inherit) whose sha256 is the current
//                    generation's, and its claudePid is the leased claude child.
//   "orchestrator" — its claudePid is the Claude Code process that opened Jen.
//   null           — any other link.
// The credential is hashed and dropped here; it is never stored in the link record. A role env var
// alone grants nothing. Never throws.
import { credentialHash, readState } from "../lib/studio-jen-state.mjs";

const LAUNCH_RE = /^(\d{1,15})\.([a-f0-9]{64})$/;

/** → "jen" | "orchestrator" | null for a register body `raw`, against the state in `home`. */
export function roleOf(home, raw, { read = readState } = {}) {
  try {
    const r = read(home);
    if (!r.ok) return null;
    const s = r.state;
    const claudePid = Number.isSafeInteger(raw?.claudePid) ? raw.claudePid : null;
    const m = LAUNCH_RE.exec(String(raw?.launch ?? ""));
    if (m && s.active && Number(m[1]) === s.generation) {
      const sameCred = s.active.credentialHash === credentialHash(m[2]);
      const samePid = !s.active.claudePid || s.active.claudePid === claudePid;
      if (sameCred && samePid) return "jen";
    }
    if (claudePid && s.orchestrator?.claudePid === claudePid && s.active) return "orchestrator";
    return null;
  } catch {
    return null;
  }
}
