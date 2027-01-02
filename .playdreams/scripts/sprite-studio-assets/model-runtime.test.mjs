// The page side of the 3D viewer runtime (model-runtime.js): ready at once on a cache hit, fetch
// then poll on first use, the offline state and its text, and the decoder groups a model names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureRuntime, groupsFor, runtimeText } from "./model-runtime.js";

const script = (answers) => {
  const calls = [];
  return {
    calls,
    apiFetch: async (path, opts = {}) => {
      calls.push(`${opts.method ?? "GET"} ${path}`);
      return answers.shift();
    },
  };
};
const load = async () => ({ three: { REVISION: "x" }, addons: {} });

test("a cache hit loads three.js with no fetch request", async () => {
  const s = script([{ state: "ready" }]);
  const r = await ensureRuntime([], { deps: { apiFetch: s.apiFetch, load } });
  assert.equal(r.ok, true);
  assert.deepEqual(s.calls, ["GET gallery/viewer/status"]);
});

test("first use asks for the groups, polls while fetching, then loads", async () => {
  const s = script([
    { state: "needs-fetch", total: 10 },
    { state: "fetching", done: 1, total: 10 },
    { state: "ready" },
  ]);
  const seen = [];
  const r = await ensureRuntime(["draco"], {
    onStatus: (x) => seen.push(x.state),
    deps: { apiFetch: s.apiFetch, load },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(s.calls, [
    "GET gallery/viewer/status?groups=draco",
    "POST gallery/viewer/fetch",
    "GET gallery/viewer/status?groups=draco",
  ]);
  assert.deepEqual(seen, ["fetching", "ready"]);
});

test("offline: no load, and the drawer's line names the size", async () => {
  const s = script([{ state: "needs-fetch" }, { state: "offline", total: 3.4 * 1024 * 1024 }]);
  const r = await ensureRuntime([], {
    deps: { apiFetch: s.apiFetch, load: () => assert.fail("loaded") },
  });
  assert.equal(r.ok, false);
  assert.equal(runtimeText(r), "Needs internet once to fetch the 3D viewer (3.4 MB)");
  assert.match(
    runtimeText({ state: "fetching", done: 1048576, total: 2097152 }),
    /1\.0 MB of 2\.0 MB/,
  );
});

test("decoder groups come from the model's facts", () => {
  assert.deepEqual(groupsFor({ extensions: { decoders: ["meshopt", "ktx2", "draco"] } }), [
    "draco",
    "ktx2",
  ]);
  assert.deepEqual(groupsFor(null), []);
  assert.deepEqual(groupsFor({ format: "fbx" }), ["fbx"]);
});
