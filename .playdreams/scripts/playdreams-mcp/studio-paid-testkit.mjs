// Shared by the paid-work suites: a project whose image generator and video provider are fakes on a
// loopback server, and a real studio host (runtime + worker thread) in this process or another one.
// FAKE_PROVIDER names the server; nothing here reaches a real provider.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { spawn } from "../lib/env-child.mjs";
import { cutout } from "../lib/sprite-studio-image-fixtures.mjs";
import { spawnEnvForTests, writeTestBudget } from "../lib/test-tmp.mjs";
import { addAction } from "../sprite-studio-actions.mjs";
import { costReport } from "../sprite-studio-budget.mjs";
import { allocateImageIds, putImage } from "../sprite-studio-collection.mjs";
import { paths, STORE_REL } from "../sprite-studio-paths.mjs";
import { bindReference } from "../sprite-studio-references.mjs";
import { createCharacter, initStore, readCharacter } from "../sprite-studio-store-core.mjs";
import * as omni from "../video-providers/omni.mjs";
import { exitOf } from "./hosted-testkit.mjs";
import { createStudioRuntime } from "./studio-runtime.mjs";
import { makeProject, waitFor } from "./studio-testkit.mjs";

const KIT = import.meta.url;
const CLI_REL = ".playdreams/scripts/jen-generate-cli.mjs";

/**
 * The provider: counts what was paid; `slowMs` delays a paid answer,
 * `pollMs` a poll's; `video` is what a poll says.
 */
export async function fakeProvider({ slowMs = 0 } = {}) {
  const s = { paid: 0, polls: 0, downloads: 0, slowMs, pollMs: 0, video: { state: "running" } };
  const server = createServer((req, res) => {
    const json = (o, ms = 0) => setTimeout(() => res.end(JSON.stringify(o)), ms).unref();
    if (req.url === "/video/submit") return json({ id: `prov-${++s.paid}` }, s.slowMs);
    if (req.url === "/image") {
      s.paid++;
      return json({ png: Buffer.from(cutout()).toString("base64") }, s.slowMs);
    }
    if (req.url.startsWith("/video/file/")) return json({ n: ++s.downloads });
    s.polls++;
    return json(s.video, s.pollMs);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { FAKE_PROVIDER: url, OPENAI_API_KEY: "sk-fake" });
  s.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return s;
}

const ask = async (path, init) => (await fetch(`${process.env.FAKE_PROVIDER}${path}`, init)).json();

/** The studio's `deps`: a video provider with Omni's models and prices that asks the fake server. */
export const fakeStudioDeps = () => ({
  provider: {
    ...{ info: omni.info, estimateCost: omni.estimateCost },
    submit: async () => ({
      providerJobId: (await ask("/video/submit", { method: "POST" })).id,
      submittedAt: new Date().toISOString(),
    }),
    poll: async (id) => ({
      ...{ progress: null, error: null, raw: {}, billing: { status: "unknown", usd: null } },
      ...(await ask(`/video/poll/${id}`)),
    }),
    fetchResult: async (id, dest) => {
      await ask(`/video/file/${id}`);
      writeFileSync(dest, "MP4");
      return { bytes: 3, sha256: "abc", mimeType: "video/mp4", durationSec: 8 };
    },
    cancel: async () => ({ ok: false }),
  },
  providerCtx: { apiKey: "fake" },
  importFn: async () => ({ ok: true }),
  driveOpts: { delayMs: 100, record: () => {} },
  resume: { everyMs: 200 },
});

/** The generator CLI's stand-in (this file, copied into the project): one paid request, a picture. */
export async function fakeCli(argv) {
  const out = argv[argv.indexOf("--out") + 1];
  const { png } = await ask("/image", { method: "POST" });
  writeFileSync(out, Buffer.from(png, "base64"));
  console.log(JSON.stringify([{ ok: true, outPath: out, estCostUsd: 0.038 }]));
}

/** A git project with a budget, the character "goblin" (with a picture) and its action "walk". */
export function paidProject() {
  const root = makeProject({ git: true });
  const limits = { perRunUsd: 50, perDayUsd: 50, requireApprovalAboveUsd: 50 };
  writeTestBudget(root, limits);
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  const cli = `import { argv } from "node:process";\nimport { fakeCli } from ${JSON.stringify(KIT)};\nfakeCli(argv);\n`;
  writeFileSync(join(root, CLI_REL), cli);
  const store = join(root, STORE_REL);
  mkdirSync(store, { recursive: true });
  initStore(store, { cwd: root });
  const now = () => new Date().toISOString();
  const rev = () => readCharacter(store, "goblin").rev;
  createCharacter(store, { id: "goblin", displayName: "Goblin", kind: "character" }, {});
  addAction(store, "goblin", { actionId: "walk", label: "Walk", kind: "loop", ifMatchRev: rev() });
  const { imageIds } = allocateImageIds(store, 1, { now });
  putImage(store, {
    ...{ imageId: imageIds[0], pngBytes: cutout(), slug: "goblin", displayName: "G", w: 32, h: 32 },
    ...{ source: "uploaded", billing: { status: "charged", usd: 0, basis: "measured" }, now },
  });
  bindReference(store, "goblin", {
    ...{ imageId: imageIds[0], makePrimary: true, ifMatchRev: rev(), now },
  });
  return { root, store };
}

const WORKER = `import(${JSON.stringify(new URL("./studio-app.mjs", KIT).href)}).then(async (app) => {
  const kit = await import(${JSON.stringify(KIT)});
  app.runWorker({ studioDeps: kit.fakeStudioDeps() });
});`;

/** One session's studio runtime: the real host worker with the fake providers. */
export const session = (root, over = {}) =>
  createStudioRuntime({
    ...{ root, intervalMs: 100, attachWaitMs: 5000 },
    spawnWorker: (data) => new Worker(WORKER, { eval: true, workerData: data }),
    ...over,
  });

/** A session in its own process, for a hard kill. Resolves once it is the host. */
export async function hostProcess(root) {
  const code = `import(${JSON.stringify(KIT)}).then(async (kit) => {
    const s = kit.session(${JSON.stringify(root)});
    await s.start();
    console.log(s.status().role);
  });`;
  const child = spawn(process.execPath, ["-e", code], {
    env: { ...spawnEnvForTests(process.env), OPENAI_API_KEY: "sk-fake" },
    harnessChild: true, // keeps the fake key
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  let out = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  const gone = new Promise((r) => child.once("exit", r));
  await waitFor(() => out.includes("host"), 30_000, "the other process to host the studio");
  return {
    kill: () => {
      child.kill("SIGKILL");
      return gone;
    },
  };
}

const SERVER = fileURLToPath(new URL("./server.mjs", KIT));

/** A real server process of one session, spoken to over its stdin and stdout. */
export function serverProcess(root) {
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...spawnEnvForTests({ ...process.env, HARNESS_PROJECT_DIR: root }),
      ...{ OPENAI_API_KEY: "sk-fake", FAKE_PROVIDER: process.env.FAKE_PROVIDER },
    },
    harnessChild: true,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const waiting = new Map();
  let buf = "";
  child.stdout.on("data", (c) => {
    buf += c;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const m of lines.map((l) => JSON.parse(l))) waiting.get(m.id)?.(m.result);
  });
  let id = 0;
  const request = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const tool = (name, args = {}) => request("tools/call", { name, arguments: args });
  const status = async () => JSON.parse((await tool("pd_status")).content[0].text);
  return {
    child,
    tool,
    status,
    exit: exitOf(child),
    is: (x) => waitFor(async () => (await status()).role === x, 30_000, x),
  };
}

const CALLS = {
  image: ["art_generate_image", { prompt: "a goblin", model: "gpt-image-2.5-flare" }],
  video: ["art_generate_take", { actionId: "walk", prompt: "walks", durationSec: 8 }],
};

/** The tool call of a session: { workdir, characterId, … } → the answer or the error, never throws. */
export const pay = (s, root, kind) => {
  const [name, args] = CALLS[kind];
  return s
    .action(name, { workdir: root, characterId: "goblin", ...args }, { via: "mcp" })
    .catch((error) => ({ error }));
};

/** The one job record of `kind` ("image" | "video") that this suite made, or null. */
export function record(store, kind) {
  const p = paths(store);
  const file = kind === "video" ? p.takeRecord("goblin", "walk", "t-001") : p.jobFile("i-002");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Let the lease of a killed host run out now instead of in minutes. */
export function expireLease(store, kind) {
  const p = paths(store);
  const file = kind === "video" ? p.takeRecord("goblin", "walk", "t-001") : p.jobFile("i-002");
  const rec = record(store, kind);
  if (rec.lease) rec.lease.expiresAt = 1;
  writeFileSync(file, JSON.stringify(rec));
}

export const ledger = (store) => costReport(store).events.map((e) => e.kind);
