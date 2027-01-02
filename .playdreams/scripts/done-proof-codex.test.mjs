// A feature of a Codex project is not closed without proof: not by the command, and not at the end of a
// turn, where the check reads the turn-end event as Codex 0.179.0 really sent it. The check starts here
// by itself; codex-hook-lists.test.mjs covers its start by codex-hook.mjs. A made-up project, no engine, no Codex.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stampFreshness } from "./feature-verify-record.mjs";
import { provenanceOf } from "./lib/feature-contract-provenance.mjs";
import { colourPng } from "./lib/reference-stage-fixture.mjs";
import { engineFreeEnv, makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, SCOPE_STATE } from "./paths.mjs";

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const { events } = JSON.parse(readFileSync(here("__fixtures__/codex-events/events.json"), "utf8"));
const STOP = events.find((e) => e.hook_event_name === "Stop");

function project() {
  const root = makeTempDir("codex-proof-");
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    const raw = typeof body === "string" || Buffer.isBuffer(body);
    writeFileSync(join(root, rel), raw ? body : JSON.stringify(body));
  };
  const ledger = (status) =>
    w(SCOPE_STATE, {
      lane: "production",
      stage: "implementation",
      engine: { engine: "godot", engineGate: "resolved" },
      feature: { id: "F1", status, startedAt: "2020-01-01T00:00:00.000Z" },
    });
  w(".playdreams/config.json", { engine: "godot", gameDir: ".", host: "codex" });
  // The turn-end check judges only a project of its own version.
  w(".playdreams/template-manifest.json", readFileSync(here("../template-manifest.json")));
  w("project.godot", "[application]\n");
  w("main.gd", "extends Node\n");
  const env = { ...engineFreeEnv(root), HARNESS_TELEMETRY: "none", GODOT_BIN: process.execPath };
  const start = (file, args, more = {}) =>
    spawnSync(process.execPath, [here(file), ...args], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      ...more,
      env: { ...env, ...more.env },
    });
  const close = (args = [], more = {}) => {
    ledger("reviewed");
    return start("scope-state.mjs", ["set-feature", "--status", "done", ...args], more);
  };
  // The turn end after someone wrote "done" into the ledger by hand.
  const turnEnd = () => {
    ledger("done");
    const input = JSON.stringify({ ...STOP, cwd: root });
    return start("../hooks/verify-feature-gate.mjs", [], {
      input,
      env: { HARNESS_PROJECT_DIR: root, PLAYDREAMS_HOST: "codex" },
    });
  };
  const prove = () => {
    w("shots/cap.png", colourPng(1));
    const pngPath = join(root, "shots", "cap.png");
    const stamp = (r, extra) => stampFreshness(r, { featureId: "F1", root, ...extra });
    w(FEATURE_VERIFY, {
      smoke: stamp({ ok: true, progress: { found: true, screens: 1, stateDelta: true } }),
      tests: stamp({ ok: true }),
      capture: stamp({ pngPath }, { pngPath }),
    });
  };
  return { root, w, close, turnEnd, prove };
}
const blocked = (r) => Boolean(r.stdout.trim()) && JSON.parse(r.stdout).decision === "block";

test("proof missing, then old: the command and the turn end both refuse", () => {
  const p = project();
  assert.equal(p.close().status, 1);
  const first = p.turnEnd();
  assert.ok(blocked(first), `missing: ${first.stdout}${first.stderr}`);
  p.prove();
  const good = p.close();
  assert.equal(good.status, 0, good.stderr);
  assert.ok(!blocked(p.turnEnd()), "fresh proof passes");
  p.w("main.gd", "extends Node\nvar changed_after_the_proof := 1\n");
  assert.equal(p.close().status, 1);
  assert.ok(blocked(p.turnEnd()), "old");
});

test("closing without proof is the user's word, given outside Codex", () => {
  const p = project();
  assert.match(p.close().stderr, /terminal of their own:\r?\n\[scope\] +node \S+ set-feature/);
  const inside = p.close(["--unverified", "ship it"], { env: { CODEX_THREAD_ID: "t" } });
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /not inside Codex/);
  assert.equal(p.close(["--unverified", "ship it"]).status, 0);
});

test("words typed in Codex are not a direct quote, and the refusal says why", () => {
  assert.throws(() => provenanceOf(project().root, "no blood", {}), /On Codex .* no prompts/);
});
