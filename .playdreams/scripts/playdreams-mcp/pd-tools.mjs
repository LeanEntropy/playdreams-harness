// The `pd` group. pd_status reports the server's role, port, links, channel state and upstream
// health. It never returns a secret (no link token, page key, bootstrap code or PD key). pd_guide is
// a deterministic lookup in guide-table.json (task -> tools, skills, order); no model chooses.
import { readFileSync } from "node:fs";
import { channelPushEnabled } from "./config.mjs";
import { STUDIO_FALLBACK } from "./studio-tools.mjs";
import { groupEnabled, groupOf } from "./tool-registry.mjs";

export const GUIDE_TABLE = JSON.parse(
  readFileSync(new URL("./guide-table.json", import.meta.url), "utf8"),
);

/** The guide entry for `task` with each tool marked available under `config`, else the task list. */
export function guideLookup(task, config = {}) {
  const hit = GUIDE_TABLE.tasks.find((t) => t.task === String(task ?? "").trim());
  if (!hit) {
    const tasks = GUIDE_TABLE.tasks.map(({ task: id, summary }) => ({ task: id, summary }));
    return { found: false, tasks };
  }
  const steps = hit.steps.map((s) =>
    s.tool ? { ...s, available: groupEnabled(groupOf(s.tool), config) } : { ...s },
  );
  return { found: true, task: hit.task, summary: hit.summary, steps };
}

const CLAUDE_CODE = "claude-code";

/**
 * Channel state from the go/no-go switch, what the client said in `initialize`, and whether claude
 * was started by studio-launch.mjs (PLAYDREAMS_CHANNEL_FLAG=1, inherited from claude's env). The
 * server cannot see claude's `--dangerously-load-development-channels`; without the marker a push
 * would be dropped, so the link stays pull and a message is claimable at once.
 */
export function channelState(config, client, env = process.env) {
  const name = client?.clientInfo?.name ?? null;
  const pushEnabled = channelPushEnabled(config);
  const clientIsClaudeCode = name === CLAUDE_CODE;
  const flagged = env?.PLAYDREAMS_CHANNEL_FLAG === "1";
  return {
    pushEnabled,
    client: name,
    clientIsClaudeCode,
    clientAdvertised: Boolean(client?.capabilities?.experimental?.["claude/channel"]),
    flagged,
    live: pushEnabled && clientIsClaudeCode && flagged,
  };
}

/**
 * pdTools({ getConfig, getClient, getHost, getUpstreams, env }) — `getHost()` returns `{ role, port,
 * generation, links }`; with no studio runtime the role is `standalone` with no port and no links.
 * `getUpstreams()` returns the hosted upstream health rows (state, source, tool count, drift).
 * `getTrash()` returns the art trash listing ({ totalBytes, entries, warn, warnBytes }) or null: its
 * size is reported only above artStudio.trashWarnGB (plan 2026-11-20 §7); nothing is ever evicted.
 * `getOverCapRefs()` returns the reference images kept out of the commit because they are above
 * artStudio.refMaxCommitMB (art-refs.mjs overCapRefs): listed so the owner knows which refs a
 * clean checkout will not have.
 */
export function pdTools({
  getConfig = () => ({}),
  getClient = () => null,
  getHost = () => ({ role: "standalone", port: null, links: [] }),
  getUpstreams = () => [],
  getTrash = () => null,
  getOverCapRefs = () => [],
  getWake = () => null,
  getJen = () => null,
  getPaidJobs = () => null,
  env = process.env,
} = {}) {
  return [
    {
      name: "pd_status",
      description:
        "PlayDreams server status: role (host, attached or standalone), studio port, links, channel state and upstream health; the art trash size once it is above the warning size; the reference images above the commit cap (they stay on this machine only).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      handler: () => {
        const host = getHost();
        let t = null;
        try {
          t = getTrash();
        } catch {}
        const trash = t?.warn
          ? {
              trash: {
                totalBytes: t.totalBytes,
                items: t.entries?.length ?? 0,
                warnBytes: t.warnBytes,
              },
            }
          : {};
        let refs = [];
        try {
          refs = getOverCapRefs() ?? [];
        } catch {}
        let paid = null; // paid jobs with an unknown outcome (sprite-studio-paid-report.mjs)
        try {
          paid = getPaidJobs();
        } catch {}
        let wake = null;
        let jen = null;
        try {
          wake = getWake();
          jen = getJen();
        } catch {}
        return {
          ...trash,
          ...(refs.length ? { refsOverCap: refs } : {}),
          ...(paid ? { unsettledPaidJobs: paid } : {}),
          ...(wake ? { wake } : {}),
          ...(jen ? { jen } : {}),
          role: host.role,
          port: host.port ?? null,
          ...(host.role === "standalone" && host.error ? { studioError: host.error } : {}),
          ...(host.role === "standalone" ? { studioFallback: STUDIO_FALLBACK } : {}),
          generation: host.generation ?? null,
          links: host.links ?? [],
          channel: channelState(getConfig(), getClient(), env),
          upstreams: getUpstreams(),
        };
      },
    },
    {
      name: "pd_guide",
      description:
        "Which PlayDreams tools and skills to use for a task, in order (a fixed table lookup). Call with an unknown task to list the tasks.",
      inputSchema: {
        type: "object",
        properties: { task: { type: "string", description: "a task id, e.g. write-gdscript" } },
        required: ["task"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: (args) => guideLookup(args?.task, getConfig()),
    },
  ];
}
