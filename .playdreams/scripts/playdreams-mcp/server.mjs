// Unified local `playdreams` MCP server: stdio front + config-driven tool registry.
// Run: node .playdreams/scripts/playdreams-mcp/server.mjs (project root from CLAUDE_PROJECT_DIR,
// else three levels above this file). No spawns on any path here; every file read is in the project.
import "../lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { overCapRefs } from "../art-refs.mjs";
import { listTrash } from "../art-trash.mjs";
import { createKnownValues } from "../lib/env-known-values.mjs";
import { loadEnvInto } from "../lib/env-layers.mjs";
import { createEnvRefresher } from "../lib/env-refresh.mjs";
import { keyFilePath } from "../lib/pd-key-file.mjs";
import { ensureTrial } from "../lib/pd-key-trial.mjs";
import { loadStudioPlugins } from "../lib/studio-plugins.mjs";
import { wakeReport } from "../lib/studio-wake-doctor.mjs";
import { unsettledPaidJobs, withPaidJobs } from "../sprite-studio-paid-report.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { toolsFor } from "./action-registry.mjs";
import { isGitRoot } from "./action-target.mjs";
import { createChannelBridge } from "./channel.mjs";
import { projectFacts, withProjectFacts } from "./char-tools-gate.mjs";
import { withListenerStatus } from "./chat-listen.mjs";
import { chatTools, withChatConfirm } from "./chat-tools.mjs";
import { civchartsTools } from "./civcharts-tools.mjs";
import { engineOf, projectRoot, readConfig, watchConfig } from "./config.mjs";
import { gdkFallbacks } from "./gdk-fallback.mjs";
import { createGodotBridge } from "./godot-bridge.mjs";
import { createHostedForwarder, pdKeyGetter } from "./hosted-forward.mjs";
import { jenBlock, jenTools, withJenStatus } from "./jen-tools.mjs";
import { createFront, guardConsole, RpcError } from "./jsonrpc-stdio.mjs";
import { createLocalInvoker } from "./local-actions.mjs";
import { mailboxTools } from "./mailbox-tools.mjs";
import { channelState, pdTools } from "./pd-tools.mjs";
import { openViaCli } from "./studio-cli-fallback.mjs";
import { createStudioRuntime } from "./studio-runtime.mjs";
import { createRegistry, groupEnabled } from "./tool-registry.mjs";

const EXIT_WAIT_MS = 5000;
export const SERVER_INFO = { name: "playdreams", version: "0.1.0" };
export const CAPABILITIES = {
  tools: { listChanged: true },
  // Always advertised; `studio.channelPush` governs only whether the server pushes.
  // `claude/channel/permission` is never sent (decision 18).
  experimental: { "claude/channel": {} },
};

/**
 * startServer({ root, input, output, errorOutput, extraTools, watch, debounceMs, guardConsole,
 * studio, godot, hosted, env, knownValues }) → { front, registry, studio, stop(), done }. `knownValues`
 * (lib/env-known-values.mjs) filters every tool result and error (Keys plan G3); default: built from
 * `root` and `env`. `studio` (false, or createStudioRuntime
 * options) starts the studio host lifecycle in the background; the front never
 * waits on it. `godot` (false, or createGodotBridge options) loads the in-process Godot tools
 * while the godot group is enabled, at start or on a config change. `hosted` (false, or
 * createHostedForwarder options) forwards the hosted groups; upstreams come from the project root. `env` (default process.env) carries PLAYDREAMS_CHANNEL_FLAG, set by studio-launch.mjs. `done` resolves once input ends, in-flight calls settle and the studio stopped.
 */
export async function startServer({
  root,
  input,
  output,
  errorOutput,
  extraTools = [],
  watch = true,
  debounceMs = 250,
  guardConsole: guard = false,
  studio = false,
  godot = {},
  hosted = {},
  env = process.env,
  knownValues = createKnownValues({ root, osEnv: env }),
} = {}) {
  const restoreConsole = guard ? guardConsole(errorOutput) : () => {};
  // The project facts (character data, the Sketchfab key) decide the char_ tools; re-read with config.
  const configOf = (config) =>
    withProjectFacts(config, projectFacts(root, { osEnv: env, engine: engineOf(config) }));
  const registry = createRegistry({
    config: configOf(readConfig(root)),
    redact: knownValues.redact,
  });
  let front = null;
  const getClient = () => front?.getClient() ?? null;
  const studioOpts = studio || {};
  // Push only when the go/no-go switch is on, this client is Claude Code and studio-launch.mjs
  // started it (PLAYDREAMS_CHANNEL_FLAG); else chat_read pulls.
  const channelLive = () => channelState(registry.config(), getClient(), env).live;
  const bridge = createChannelBridge({
    notify: (method, params) => front?.notify(method, params),
    isLive: channelLive,
  });
  const runtime = studio
    ? createStudioRuntime({
        root,
        getClient,
        getChannel: channelLive,
        onChat: (messages) => bridge.onChat(messages),
        logStream: errorOutput,
        ...studioOpts,
      })
    : null;
  const studioStore = () => storeRoot(root);
  for (const t of pdTools({
    getConfig: () => registry.config(),
    getClient,
    getHost: runtime ? () => runtime.status() : undefined,
    getUpstreams: () => hostedFwd?.status() ?? [],
    getTrash: () => listTrash(root),
    getOverCapRefs: () => overCapRefs(root),
    getWake: () => wakeReport(root),
    getPaidJobs: () => (runtime ? unsettledPaidJobs(studioStore()) : null),
    getJen: runtime ? () => jenBlock(root, { runtime }) : undefined,
    env,
  }))
    registry.register(t);
  // Optional market data: always listed, fails soft per call (no key, no network, API error).
  for (const t of civchartsTools({ root })) registry.register(t);
  if (runtime) {
    await loadStudioPlugins(root); // dev checkout + local opt-in only; none elsewhere
    // The studio and art groups: one tool per action-registry entry, run by the host worker; a
    // write tool requires `workdir` (git projects) and runs in process while no host answers.
    const local = createLocalInvoker(root);
    // studio_open with no host here (standalone: the worker could not start, or the lock is another
    // program's) starts the studio CLI instead, so the studio is always reachable.
    const openFallback = (args) =>
      runtime.status().role === "standalone" ? openViaCli(root, args) : null;
    for (const t of toolsFor({
      forward: runtime.action,
      git: isGitRoot(root),
      local,
      openFallback,
    }))
      registry.register(t);
    for (const t of chatTools({ runtime, root })) registry.register(t);
    for (const t of jenTools({ root, runtime, env })) registry.register(t);
    for (const t of mailboxTools({ runtime, root })) registry.register(t);
  }
  // The godot group: registered once the bundle loads; the registry hides it while disabled.
  const godotBridge = godot ? createGodotBridge(godot) : null;
  const syncGodot = async (config) => {
    if (!godotBridge || !groupEnabled("godot", config)) return;
    for (const t of await godotBridge.load()) registry.register(t);
  };
  await syncGodot(registry.config());
  // The hosted groups: the cached last-good lists now; session starts run in the background once
  // the front exists, and a changed list sends list_changed while its group is listed.
  const keyFile = keyFilePath({ env });
  const hostedFwd = hosted
    ? createHostedForwarder({
        root,
        getKey: pdKeyGetter(root, { osEnv: env, keyFile }),
        keyFile,
        // The install's trial, minted on the first hosted call with no key (sign-in plan §8).
        mintTrial: () => ensureTrial({ keyFile, env, root }),
        fallbacks: gdkFallbacks(),
        ...hosted,
        onTools: (group, tools) => {
          if (registry.replaceGroup(group, tools))
            front?.notify("notifications/tools/list_changed");
        },
      })
    : null;
  hostedFwd?.loadCached();
  const syncHosted = (config) => {
    for (const g of hostedFwd?.groups() ?? []) if (groupEnabled(g, config)) hostedFwd.ensure(g);
  };
  const withStudio = withJenStatus(
    withListenerStatus(
      withChatConfirm((n, a, c) => registry.call(n, a, c), runtime),
      runtime ? root : null,
    ),
    runtime ? root : null,
    runtime,
  );
  const callTool = runtime ? withPaidJobs(withStudio, studioStore) : withStudio;
  for (const t of extraTools) registry.register(t);

  front = createFront({
    input,
    output,
    errorOutput,
    serverInfo: SERVER_INFO,
    capabilities: CAPABILITIES,
    // The link re-registers with its client name and channel state once the client is known.
    onInitialize: () => runtime?.refresh(),
    handlers: {
      "tools/list": () => ({ tools: registry.list() }),
      "tools/call": (params, f) => {
        if (typeof params?.name !== "string") throw new RpcError(-32602, "tools/call needs a name");
        return callTool(params.name, params.arguments, { log: f.log, client: f.getClient() });
      },
    },
  });

  syncHosted(registry.config());
  const watcher = watch
    ? watchConfig(
        root,
        async (config) => {
          await syncGodot(config);
          if (registry.setConfig(configOf(config)))
            front.notify("notifications/tools/list_changed");
          syncHosted(config);
          runtime?.refresh();
        },
        { debounceMs },
      )
    : { close() {} };

  runtime?.start().catch(() => {});

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    watcher.close();
    restoreConsole();
  };
  const done = front.done.then(async () => {
    await Promise.all([hostedFwd?.stop(), runtime?.stop()]);
    stop();
  });
  return { front, registry, studio: runtime, stop: () => front.close(), done };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = projectRoot();
  guardConsole(process.stderr);
  // The OS env BEFORE any file overwrites it: Keys page saves re-resolve against it, so an
  // overwritten file value never comes back as "OS" (lib/env-refresh.mjs).
  const osEnvSnapshot = { ...process.env };
  try {
    // Names and values stay in-process; resolveEnv warnings name keys only.
    loadEnvInto(root);
  } catch (e) {
    process.stderr.write(`[playdreams] env not loaded: ${e?.name ?? "error"}\n`);
  }
  // Probe mode (migrations/playdreams-mcp.mjs): no studio host and no hosted call, so the update's
  // one probe spawn binds no port and makes no network request.
  const probe = process.env.PD_MCP_PROBE === "1";
  const refresher = createEnvRefresher({ root, snapshot: osEnvSnapshot });
  const knownValues = createKnownValues({ root, osEnv: osEnvSnapshot });
  const onEnvChanged = () => {
    knownValues.invalidate();
    return refresher.refresh();
  };
  const server = await startServer({
    root,
    input: process.stdin,
    output: process.stdout,
    errorOutput: process.stderr,
    studio: probe ? false : { osEnvSnapshot, onEnvChanged },
    hosted: probe ? false : {},
    knownValues,
  });
  // The process ends by itself once everything stopped. Whatever is still open after the input closed
  // and the running calls finished must not keep it: the timer holds nothing open, it only ends that.
  // A paid call another session runs through this studio is waited for first (at most PAID_WAIT_MS),
  // and the studio then gets its own EXIT_WAIT_MS to end.
  const lastResort = (waited = false) =>
    setTimeout(() => {
      const waiting = server.studio?.draining() ?? false;
      if (waiting || waited) return lastResort(waiting);
      const open = process.getActiveResourcesInfo().join(", ");
      process.stderr.write(`[playdreams] still open after the input closed: ${open}; exiting\n`);
      process.exit(0);
    }, EXIT_WAIT_MS).unref();
  server.front.done.then(() => lastResort());
}
