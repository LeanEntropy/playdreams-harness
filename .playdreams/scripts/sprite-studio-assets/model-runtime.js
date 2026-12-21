// The page side of the 3D viewer runtime (plan 2026-12-09 §4.1, §4.1a): ask the studio to fetch the
// pinned three.js groups a model needs, poll until they are ready, then import three.js through
// the page's import map. A Gallery with no models never calls this, so it loads none of it.
//
//   ensureRuntime(groups, { onStatus, signal, deps }) -> Promise<{ ok: true, three, addons } |
//     { ok: false, state, reason?, total }>   state: offline | failed | aborted
//   runtimeText(status) -> the line the drawer shows while fetching / when it cannot
//   groupsFor(meta) -> the extra groups a model's facts name (draco, ktx2)
import { afterChat, apiFetch } from "./ss-common.js";

const POLL_MS = 400;
const MAX_POLLS = 600; // the server's whole-job timeout is 3 minutes; this outlasts it
const mb = (n) => `${(Number(n) / (1024 * 1024)).toFixed(1)} MB`;

export function groupsFor(meta) {
  if (meta?.format === "fbx") return ["fbx"];
  const d = meta?.extensions?.decoders ?? [];
  return ["draco", "ktx2"].filter((g) => d.includes(g));
}

export function runtimeText(s) {
  if (!s) return "";
  if (s.state === "fetching") return `Fetching the 3D viewer… ${mb(s.done)} of ${mb(s.total)}`;
  if (s.state === "offline") return `Needs internet once to fetch the 3D viewer (${mb(s.total)})`;
  if (s.state === "failed") return `The 3D viewer could not be fetched: ${s.reason ?? "unknown error"}`;
  if (s.state === "needs-fetch") return `The 3D viewer is fetched on first use (${mb(s.total)})`;
  return "";
}

const sleep = (ms, signal) =>
  new Promise((ok) => {
    const t = setTimeout(ok, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), ok()), { once: true });
  });

let modules = null; // one import per page: three and the addons this page has needed so far
async function load(groups) {
  modules ??= { three: await import("three"), addons: {} };
  const a = modules.addons;
  a.GLTFLoader ??= (await import("three/addons/loaders/GLTFLoader.js")).GLTFLoader;
  a.OrbitControls ??= (await import("three/addons/controls/OrbitControls.js")).OrbitControls;
  a.RoomEnvironment ??= (await import("three/addons/environments/RoomEnvironment.js")).RoomEnvironment;
  a.MeshoptDecoder ??= (await import("three/addons/libs/meshopt_decoder.module.js")).MeshoptDecoder;
  if (groups.includes("draco")) a.DRACOLoader ??= (await import("three/addons/loaders/DRACOLoader.js")).DRACOLoader;
  if (groups.includes("ktx2")) a.KTX2Loader ??= (await import("three/addons/loaders/KTX2Loader.js")).KTX2Loader;
  if (groups.includes("fbx")) a.FBXLoader ??= (await import("three/addons/loaders/FBXLoader.js")).FBXLoader;
  return modules;
}

export async function ensureRuntime(groups = [], { onStatus, signal, deps = {} } = {}) {
  const call = deps.apiFetch ?? apiFetch;
  await (deps.afterChat ?? afterChat)(); // the interface and the chat first (first paint)
  if (signal?.aborted) return { ok: false, state: "aborted" };
  const q = groups.length ? `?groups=${groups.map(encodeURIComponent).join(",")}` : "";
  let s = await call(`gallery/viewer/status${q}`);
  if (s.state !== "ready") s = await call("gallery/viewer/fetch", { method: "POST", body: { groups } });
  for (let i = 0; s.state === "fetching" && i < MAX_POLLS; i++) {
    onStatus?.(s);
    await sleep(POLL_MS, signal);
    if (signal?.aborted) return { ok: false, state: "aborted" };
    s = await call(`gallery/viewer/status${q}`);
  }
  onStatus?.(s);
  if (s.state !== "ready") return { ok: false, state: s.state, reason: s.reason, total: s.total };
  const m = await (deps.load ?? load)(groups);
  return { ok: true, ...m };
}
