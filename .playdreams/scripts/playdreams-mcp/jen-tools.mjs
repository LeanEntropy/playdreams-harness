// The dedicated Jen session from a session: studio_jen_open, studio_jen_close, studio_jen_status
// (lib/studio-jen.mjs does the work; the CLI studio-jen.mjs is the same). Presence comes from the
// host's link registry: Jen is `live` when a link carries the host-verified "jen" role
// (link-roles.mjs). withJenStatus adds a `jen` block to studio_open's result, and the orchestrator
// UX rule: while Jen is absent, `studio.jen.offerOnStudioOpen` is on and no decline was recorded in
// the last 12 h, `jen.ask` carries the one question to put to the user, verbatim.
import { claudePidOf } from "../lib/claude-pid.mjs";
import { readIdentity } from "../lib/proc-identity.mjs";
import { idProblem, jenClose, jenConfig, jenOpen, jenStatus } from "../lib/studio-jen.mjs";
import { readState, withLock } from "../lib/studio-jen-state.mjs";
import { readConfig } from "./config.mjs";

export const JEN_ASK =
  "I opened the Art Studio. If you wish to chat directly with Jen in the studio I will open an additional Jen terminal. Otherwise messages there will be rerouted to me. Should I start Jen in a new terminal?";
export const DECLINE_MS = 12 * 60 * 60_000;
const OBJ = { type: "object", additionalProperties: false };
const RUNNING = new Set(["live", "waiting", "starting"]);

const linkedOf = (runtime) => {
  try {
    return (runtime?.status?.().links ?? []).some((l) => l.role === "jen");
  } catch {
    return false;
  }
};

/** The `jen` block for studio_open and pd_status. */
export function jenBlock(root, { runtime, now = Date.now, config = readConfig(root) } = {}) {
  const s = jenStatus(root, { linked: linkedOf(runtime), now });
  const cfg = jenConfig(config);
  const out = { state: s.state, line: s.line, running: RUNNING.has(s.state) };
  if (s.permission) out.permission = s.permission.mode;
  const declined = Date.parse(readDecline(root) ?? "");
  const recent = Number.isFinite(declined) && now() - declined < DECLINE_MS;
  if (!out.running && cfg.offerOnStudioOpen && !recent) {
    out.ask = JEN_ASK;
    out.onYes = "studio_jen_open";
    out.onNo = "studio_jen_status {decline: true}, then follow `listener`";
  }
  return out;
}

const readDecline = (root) => readState(root).state?.declinedAt ?? null;

/** studio_open's result gains `jen`; a running Jen owns the chat, so no listener is spawned. */
export function withJenStatus(call, root, runtime) {
  return async (name, args, ctx) => {
    const res = await call(name, args, ctx);
    const sc = res?.structuredContent;
    if (name !== "studio_open" || !root || res?.isError || !sc?.opened) return res;
    const jen = jenBlock(root, { runtime });
    const out = { ...sc, jen };
    if (jen.running && out.listener) {
      out.listener = {
        ...out.listener,
        spawn: false,
        line: "The dedicated Jen session owns the chat.",
      };
    }
    return {
      ...res,
      structuredContent: out,
      content: [{ type: "text", text: JSON.stringify(out) }],
    };
  };
}

async function caller(env) {
  const claudePid = claudePidOf({ env, server: true });
  return { claudePid, identity: claudePid ? await readIdentity(claudePid) : null };
}

/** jenTools({ root, runtime, env, open, close }) — `open`/`close` are injectable (tests). */
export function jenTools({ root, runtime, env = process.env, open = jenOpen, close = jenClose }) {
  return [
    {
      name: "studio_jen_open",
      description:
        "Open the dedicated Jen session in its own terminal window, wired to the studio chat.",
      inputSchema: { ...OBJ, properties: { resume_id: { type: "string" } } },
      annotations: { readOnlyHint: false },
      handler: async (args) => {
        if (args?.resume_id != null) {
          const bad = idProblem(args.resume_id, "resume id");
          if (bad) return { ok: false, error: bad };
        }
        const r = await open(root, {
          caller: await caller(env),
          resumeId: args?.resume_id ?? null,
        });
        if (!r.ok) return { ok: false, error: r.error, ...(r.manual ? { manual: r.manual } : {}) };
        return {
          ok: true,
          state: r.already ? r.state : "starting",
          ...(r.permission ? { permission: r.permission } : {}),
          line: r.already
            ? r.line
            : "Jen's window is opening; she answers the studio chat once it is up.",
        };
      },
    },
    {
      name: "studio_jen_close",
      description:
        "Close the dedicated Jen session (only what the harness started). Studio chat then comes to you.",
      inputSchema: { ...OBJ, properties: {} },
      annotations: { readOnlyHint: false, destructiveHint: true },
      handler: async () => close(root),
    },
    {
      name: "studio_jen_status",
      description:
        "The dedicated Jen session's state. decline: true records the user's no (not asked again for 12 h).",
      inputSchema: { ...OBJ, properties: { decline: { type: "boolean" } } },
      annotations: { readOnlyHint: false },
      handler: (args) => {
        if (args?.decline === true)
          withLock(root, (s) => ({ state: { ...s, declinedAt: new Date().toISOString() } }));
        return jenBlock(root, { runtime });
      },
    },
  ];
}
