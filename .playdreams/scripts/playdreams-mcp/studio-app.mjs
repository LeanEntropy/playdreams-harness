// The studio host worker's body: the Companion server with Sprite Studio mounted, behind the live
// link routes. It runs in a worker_thread (runWorker) so a synchronous domain child never blocks
// the stdio front. No tunnel registration (never startWithRegistry), no serve state (the Companion
// pidfile lives in OS temp), so only createCompanionServer and spriteStudioContext are used.
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { parentPort, workerData } from "node:worker_threads";
import { startHostScan } from "../art-scan-host.mjs";
import { createCompanionServer } from "../companion-serve.mjs";
import { humanActorId, ownerLogin } from "../lib/human-identity.mjs";
import { promptAt } from "../lib/permission-mode.mjs";
import { loadStudioPlugins } from "../lib/studio-plugins.mjs";
import { startProjectJobs } from "../project-tabs.mjs";
import { readImage } from "../sprite-studio-collection.mjs";
import { startPaidResume } from "../sprite-studio-paid-resume.mjs";
import { createPaidWork } from "../sprite-studio-paid-work.mjs";
import { invoke as registryInvoke } from "./action-registry.mjs";
import { createBudgetRoutes, isBudgetRequestId } from "./budget-routes.mjs";
import { createCaptureRoutes } from "./capture-routes.mjs";
import { createChatFiles } from "./chat-files.mjs";
import { linkRows } from "./chat-index.mjs";
import { listeningOf } from "./chat-listening.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createThreadFiles, createThreads } from "./chat-threads.mjs";
import { guardChatSink, prepareChatGuard } from "./chat-value-guard.mjs";
import { createStudioEnvRoutes, envAckChannel } from "./env-settings-routes.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { createLinkKeys } from "./link-keys.mjs";
import { createLiveRoutes } from "./live-stream.mjs";
import { createPdSigninRoutes } from "./pd-signin-routes.mjs";
import { studioApprovals } from "./spend-host-approvals.mjs";
import { createBootstrap } from "./studio-bootstrap.mjs";
import { hostDrain } from "./studio-drain.mjs";
import { pidAlive, studioPaths } from "./studio-host.mjs";
import { listen, mountStudioRoutes } from "./studio-routes.mjs";
import { hostStartTasks } from "./studio-start-tasks.mjs";
import { openStudioStore } from "./studio-store-heal.mjs";
import { createVideoSettingsRoutes } from "./video-settings-routes.mjs";

/**
 * createStudioApp({ root, generation, hostLinkId, preferredPort, storeDeps, invoke, approve,
 * approvals, opener, chatSink, chrome, captureTimeoutMs, now, emit }). Only the host-lock holder
 * (studio-host-lock.mjs) calls it: it mints the session token, then binds. `generation` is the
 * holder's nonce (links send it as x-pd-generation). `chrome` is the full-page capture's test seam
 * ({ discoverBrowser, spawnFn, connectFn }). `invoke` defaults to the action registry with deps
 * { ctx, bootstrap, hub, studio, chat, opener }. `approvals` defaults to this worker's own
 * (spend-host-approvals.mjs; cards over SSE); null leaves paid work failing closed. It is also the
 * Sprite Studio context's `ctx.approvals`. → { port, ctx, hub, server, approvals, invoke, close() }.
 * `emit(msg)` reports `links` to the owning thread. `backgroundScan` (the real worker only) runs
 * the art scan, refs migrate once (studio-start-tasks.mjs) and the Character Studio Blender jobs
 * while their Settings toggle is on (project-tabs.mjs). Throws when the store is not gitignored. */
export async function createStudioApp({
  root,
  generation,
  hostLinkId,
  preferredPort = 0,
  storeDeps = {},
  invoke,
  approve,
  approvals,
  opener,
  chatSink,
  isAlive,
  chrome,
  captureTimeoutMs,
  now = Date.now,
  emit = () => {},
  login,
  backgroundScan = false,
  osEnvSnapshot,
  envChanged,
  studioDeps,
}) {
  const ss = openStudioStore({ root, storeDeps });
  if (studioDeps) ss.deps = studioDeps; // test seam: a fake video provider
  ss.paidWork = createPaidWork({ onChange: (running) => emit({ type: "paid", running }) });
  // Host start: the screenshot sweep, and (the real worker) refs migrate within a time budget.
  hostStartTasks(root, { repoRoot: ss.repoRoot, now, refs: backgroundScan });
  const ctx = {
    port: null,
    token: ss.token,
    pageKey: randomBytes(32).toString("hex"),
    generation,
    hostLinkId,
    // The human's GitHub login (PD key file identity, read once here; never the key), else null.
    login: login === undefined ? ownerLogin() : login,
  };
  ss.login = ctx.login; // the shells show the viewer by it
  ss.pageKey = ctx.pageKey; // the Gallery's delete / Empty trash routes check it
  let budget = null;
  let store = null;
  const hub = createLinkHub({
    now,
    home: root, // link roles (link-roles.mjs) from this studio's Jen state
    onChange: (links) => {
      emit({ type: "links", links });
      // Open tabs keep their session picker and "no session connected" line current: the store
      // broadcasts the rows (with `listening`) when they change.
      if (store?.linksChanged) store.linksChanged();
      else hub.broadcast("links", { links: linkRows(hub) });
    },
  });
  // Image threads ("Work on this") share the chat store; a reply's `images` name collection records.
  const imageExists = (id) => {
    try {
      return Boolean(readImage(ss.root, id));
    } catch {
      return false;
    }
  };
  // Known key values: the stored chat is swept once BEFORE the store restores it.
  const known = prepareChatGuard({ studioRoot: root, envRoot: ss.repoRoot, osEnv: osEnvSnapshot });
  const threads = createThreads({ files: createThreadFiles(root), now });
  store = guardChatSink(
    chatSink ??
      createChatStore({
        ...{ hub, hostLinkId, now, files: createChatFiles(root), isAlive, threads, imageExists },
        listening: (l, s, p) => listeningOf(root, l, { isAlive, sessionOf: s, proven: p }),
        promptAt: (pid) => promptAt(root, pid),
      }),
    known,
  );
  // Each link's key binding (hashes only), read again after a takeover. A binding stays while its
  // link is registered, its pid lives or a message is open for it.
  const alive = isAlive ?? pidAlive;
  const linkKeys = createLinkKeys({
    file: studioPaths(root).linkKeys,
    keep: (id, pid) => hub.has(id) || (pid !== null && alive(pid)) || store.openFor?.(id) === true,
  });
  linkKeys.prune();
  // Timeouts (pushed → claimable after 60 s) and dead-link reroutes.
  const ticker = setInterval(() => {
    store.tick?.();
    budget?.tick();
    gate?.tick?.();
  }, 1000);
  ticker.unref();
  const server = createCompanionServer({ root, spriteStudio: ss });
  let [closed, scan, projectJobs, resume] = [false, null, null, null];
  const close = () =>
    new Promise((resolve) => {
      if (closed) return resolve();
      closed = true;
      clearInterval(ticker);
      scan?.stop();
      projectJobs?.stop();
      resume?.stop();
      hub.close();
      server.close(() => resolve());
      server.closeAllConnections();
    });
  // The host lock is exclusive for the process's life; only a closed app refuses mutating requests.
  const [fence, onSuperseded] = [async () => closed, () => {}];
  Object.assign(ss, { projectGeneration: generation, projectLive: () => !closed && !!generation });
  if (backgroundScan && ss.repoRoot) projectJobs = startProjectJobs(ss, hub);
  const gate =
    approvals === undefined
      ? studioApprovals({ ctx, hub, now, store: ss.root, tainted: (id) => store.tainted?.(id) })
      : approvals;
  if (gate) ss.approvals = gate;
  const bootstrap = createBootstrap({ ctx, now });
  ss.enter = bootstrap.enter; // for the form post of studio-tab-open.mjs
  // Budget requests are approval cards too: a bgt_ id is decided by the budget routes (Settings).
  budget = createBudgetRoutes({
    ctx,
    repoRoot: ss.repoRoot,
    broadcast: (event, data) => hub.broadcast(event, data),
    login: ctx.login,
    env: process.env,
    now,
  });
  const videoSettings = createVideoSettingsRoutes({
    ctx,
    repoRoot: ss.repoRoot,
    cfg: () => ss.cfg,
  });
  const envSnapshot = osEnvSnapshot ?? { ...process.env }; // the OS env before the first .env load
  const envSettings = createStudioEnvRoutes({
    ctx,
    ss,
    now,
    osEnvSnapshot: envSnapshot,
    envChanged,
  });
  const pdSignin = createPdSigninRoutes({ ctx, home: ss.repoRoot, osEnv: envSnapshot });
  const cards = gate && {
    ...gate,
    // The decision names the human: github:<login> when the host knows it.
    decide: (id, b, key) =>
      isBudgetRequestId(id)
        ? budget.decide(id, b)
        : { ...gate.decide(id, b, key), decidedBy: humanActorId(ctx.login, "human:studio-ui") },
    pending: () => [...gate.pending(), ...budget.cards()],
  };
  // `studio`: the art actions' Sprite Studio context; `chat` answers art-actor.mjs's live-chat_id test.
  const deps = {
    ctx,
    bootstrap,
    hub,
    studio: ss,
    chat: store,
    envSnapshot,
    ...(opener ? { opener } : {}),
    ...(chrome ? { chrome } : {}),
    ...(captureTimeoutMs ? { captureTimeoutMs } : {}),
  };
  // A session's own action call shows as a step line in the studio chat (the name, never the args).
  // Its result passes the matcher here too: this worker alone holds the Keys page's detected paths.
  await loadStudioPlugins(root); // a dev checkout's opted-in plugins: actions, page scripts
  const runAction = async (name, args, meta) => {
    if (meta?.via === "mcp") store.activity?.(meta.linkId, name, meta.chatId);
    try {
      return known.redact(
        await registryInvoke(name, args, meta, { deps, approvals: gate ?? undefined }),
      );
    } catch (e) {
      if (typeof e?.message === "string") e.message = known.redact(e.message);
      throw e;
    }
  };
  const routes = createLiveRoutes({
    ctx,
    hub,
    chatSink: store,
    bootstrap,
    invoke: invoke ?? runAction,
    approve,
    approvals: cards ?? undefined,
    fence,
    onSuperseded,
    linkKeys,
  });
  const captures = createCaptureRoutes({ ctx, hub });
  mountStudioRoutes(server, {
    ...{ ctx, hostLinkId, fence, onSuperseded, scan: () => scan },
    groups: [budget, videoSettings, envSettings, pdSignin, routes, captures],
  });
  const drain = hostDrain(server, ss.paidWork);
  const port = await listen(server, preferredPort);
  ctx.port = port;
  ss.port = port; // checkRequest and the shell refuse a context without the bound port
  scan = backgroundScan && ss.repoRoot ? startHostScan(ss.repoRoot) : null;
  ss.artScan = scan; // the Gallery reads its state and stops / resumes it (art-gallery-scan-routes)
  if (backgroundScan) resume = startPaidResume(ss, ss.deps?.resume); // the last host's open jobs
  const app = { port, ctx, hub, store, server, approvals: gate, invoke: invoke ?? runAction };
  return { ...app, drain, close };
}

/** The worker_thread entry. Posts `listening`, `links`, `paid`, `drained` or `failed` (a code only). */
export async function runWorker(extra = {}) {
  const emit = (m) => parentPort.postMessage(m);
  const envChanged = envAckChannel(parentPort, emit);
  try {
    const app = await createStudioApp({
      ...{ ...workerData, emit, envChanged, backgroundScan: true },
      ...extra,
    });
    parentPort.on("message", (m) => {
      if (m?.type === "drain") app.drain().then(() => emit({ type: "drained" }));
    });
    emit({ type: "listening", port: app.port });
  } catch (e) {
    emit({ type: "failed", code: typeof e?.code === "string" ? e.code : "ERROR" });
  }
}

/**
 * Test seam: a spawnWorker factory that runs the app in this thread, with in-process deps (store
 * deps, an invoke spy). The handle mirrors a Worker: `message`/`exit` events and `terminate()`.
 */
export function inProcessWorkerFactory(extra = {}) {
  return (data) => {
    const handle = new EventEmitter();
    let gone = false;
    const emit = (m) => !gone && handle.emit("message", m);
    const ready = createStudioApp({ ...data, ...extra, emit }).then(
      (app) => {
        handle.app = app;
        emit({ type: "listening", port: app.port });
        return app;
      },
      (e) => {
        emit({ type: "failed", code: e?.code ?? "ERROR" });
        return null;
      },
    );
    handle.postMessage = (m) => {
      if (m?.type === "drain")
        ready.then((app) => app?.drain()).then(() => emit({ type: "drained" }));
    };
    handle.terminate = async () => {
      if (gone) return;
      gone = true;
      await (await ready)?.close();
      handle.emit("exit", 1);
    };
    return handle;
  };
}
