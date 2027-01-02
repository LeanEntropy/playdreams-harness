// The opt-in bridge port: stable per project path across runs and spellings; precedence OS env >
// config > default; an unset config keeps the adapter default byte for byte; the editor-identity
// verdict (collision / unverifiable / ours / unknown) and the refusal that names the fix.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bridgePortEnv,
  bridgePortFor,
  COLLISION_FIX,
  derivedBridgePort,
  editorPortVerdict,
  portDecision,
} from "./bridge-port-derive.mjs";
import { bridgePreflight, resolveBridgePort } from "./editor-bridge-port.mjs";

const SPEC = { id: "b", label: "Bridge", env: ["A_PORT", "B_PORT"], default: 6505 };

test("derived port: stable across runs and spellings (Windows case, slashes, trailing slash)", () => {
  const a = derivedBridgePort("C:\\Work\\MyGame", { platform: "win32" });
  for (const p of ["c:/work/mygame", "C:\\WORK\\MyGame\\", "c:\\work\\mygame/"])
    assert.equal(derivedBridgePort(p, { platform: "win32" }), a, p);
  assert.equal(derivedBridgePort("C:\\Work\\MyGame", { platform: "win32" }), a, "same next run");
  assert.ok(a >= 17000 && a <= 17999, `in range: ${a}`);
  const posix = derivedBridgePort("/home/u/game", { platform: "linux" });
  assert.equal(derivedBridgePort("/home/u/game/", { platform: "linux" }), posix);
  assert.ok(posix >= 17000 && posix <= 17999);
});

test("precedence: a set adapter env key > config > default", () => {
  const derive = () => 17042;
  const run = (env, config) =>
    bridgePortFor({ env, config, projectRoot: "/p", spec: SPEC, derive });
  assert.deepEqual(run({ B_PORT: "7001" }, { editorBridgePort: "derived" }), {
    port: 7001,
    source: "env:B_PORT",
  });
  assert.deepEqual(run({}, { editorBridgePort: "derived" }), { port: 17042, source: "derived" });
  assert.deepEqual(run({}, { editorBridgePort: 7444 }), { port: 7444, source: "config" });
  assert.deepEqual(run({ A_PORT: "nope" }, { editorBridgePort: 7444 }), {
    port: 7444,
    source: "config",
  });
  assert.deepEqual(run({}, { editorBridgePort: "70000" }), { port: 6505, source: "default" });
  assert.deepEqual(run({}, {}), { port: 6505, source: "default" });
  assert.equal(resolveBridgePort({}, SPEC, { editorBridgePort: 7444 }), 7444, "3rd arg = config");
});

test("unset config keeps the default byte for byte: same port, no env added, same verdict", () => {
  assert.equal(resolveBridgePort({}, SPEC), 6505);
  assert.equal(resolveBridgePort({}, SPEC, null), 6505);
  assert.equal(resolveBridgePort({}, SPEC, {}), 6505);
  assert.deepEqual(bridgePortEnv({ env: {}, config: {}, projectRoot: "/p", spec: SPEC }), {});
  const runner = () => ({ listening: false });
  const a = bridgePreflight({ env: {}, platform: "win32", runner, spec: SPEC, config: null });
  const b = bridgePreflight({ env: {}, platform: "win32", runner, spec: SPEC, config: {} });
  assert.deepEqual([a.port, a.verdict, a.message], [b.port, b.verdict, b.message]);
  assert.equal(a.port, 6505);
  assert.equal(a.editor, undefined, "no opt-in: no editor check");
});

test("the launcher env: the adapter's first key, only when config opts in and no key is set", () => {
  const args = { config: { editorBridgePort: "derived" }, projectRoot: "/p", spec: SPEC };
  const derive = () => 17100;
  assert.deepEqual(bridgePortEnv({ ...args, env: {}, derive }), { A_PORT: "17100" });
  assert.deepEqual(bridgePortEnv({ ...args, env: { B_PORT: "9" }, derive }), {}, "OS key wins");
});

const cmdOf = (dir) => `"C:\\Godot\\godot.exe" -e --path "${dir}"`;

test("editor identity: own game dir is ours; another project is a collision", () => {
  const live = (ownerCmd) => ({ listening: true, ownerAlive: true, owningPid: 9, ownerCmd });
  const opt = { platform: "win32" };
  assert.equal(editorPortVerdict(live(cmdOf("C:\\Work\\MyGame\\")), "c:/work/mygame", opt), "ours");
  assert.equal(
    editorPortVerdict(live(cmdOf("C:\\Work\\Other")), "c:/work/mygame", opt),
    "collision",
  );
  assert.equal(editorPortVerdict(live("C:\\x\\nginx.exe"), "c:/work/mygame", opt), "collision");
  assert.equal(editorPortVerdict({ listening: false }, "c:/work/mygame", opt), "free");
});

test("editor identity: an unreadable owner is unverifiable, never ready; off Windows unknown", () => {
  const blind = { listening: true, ownerAlive: true, owningPid: 9, ownerCmd: null };
  assert.equal(editorPortVerdict(blind, "c:/g", { platform: "win32" }), "unverifiable");
  const d = portDecision("unverifiable", { port: 17001, source: "derived" });
  assert.deepEqual([d.proceed, d.ready], [false, false]);
  assert.equal(editorPortVerdict({ listening: true }, "/g", { platform: "linux" }), "unknown");
  assert.equal(portDecision("unknown", { port: 1, source: "derived" }).ready, false);
});

test("a forced collision (injected derive) refuses in preflight with the fix", () => {
  const runner = () => ({
    listening: true,
    ownerAlive: true,
    owningPid: 77,
    ownerIsBridge: false,
    ownerCmd: cmdOf("D:\\someone\\else"),
  });
  const r = bridgePreflight({
    env: {},
    platform: "win32",
    runner,
    spec: SPEC,
    config: { editorBridgePort: "derived" },
    derive: () => 17321,
  });
  assert.deepEqual([r.port, r.source, r.verdict, r.ready], [17321, "derived", "collision", false]);
  assert.ok(r.message.includes(COLLISION_FIX), r.message);
});
