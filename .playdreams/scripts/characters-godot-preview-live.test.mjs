// LIVE proof of the studio's Godot pictures with the real protected start (design 2026-12-23, 5): the
// game cannot change its project, nothing is left running, an unchanged Godot repeats the picture of a
// fresh one, and a hung, crashed or stateful game does not spoil the next picture. Six protected
// starts, one at a time. Opt-in: PD_GODOT_LIVE=1 and GODOT_BIN; unasked it SKIPS, asked without an engine
// it FAILS.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createGodotPreview, KEEPS } from "./characters-godot-preview.mjs";
import { digest, game, SHADER } from "./characters-godot-preview-live-fixture.mjs";
import { godotSession } from "./characters-godot-session.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { previewHome, protectedStart } from "./lib/godot-protected-start.mjs";
import { ensureSessionToken } from "./sprite-studio-auth.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

const live = liveGodot();
const BIN = live.bin;
const skip = process.platform === "win32" ? live.skip : "the protected start is for Windows only";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function snapshot(dir) {
  const all = new Map();
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const at = join(e.parentPath, e.name);
    all.set(at, e.isDirectory() ? "folder" : `${digest(readFileSync(at))} ${statSync(at).mtimeMs}`);
  }
  return all;
}
const processes = () => {
  const { stdout } = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'character_preview.gd|-n 97 127' -and $_.Name -match '^(godot|ping)' } | % ProcessId",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return stdout.split(/\s+/).filter(Boolean);
};
const spread = (all) => {
  const s = [...all].sort((a, b) => a - b).map(Math.round);
  return `median ${s[s.length >> 1]} ms, worst ${s.at(-1)} ms, n=${s.length}`;
};

test("the protected Godot draws the game's own scene and cannot change it", {
  skip,
  timeout: 600000,
}, async (t) => {
  const g = await game(BIN);
  const imported = await runGodotImport({ godotBin: BIN, projectDir: g.dir });
  assert.equal(imported.ok, true, imported.reason);
  assert.equal(processes().length, 0, "another picture process is open");
  const before = snapshot(g.dir);
  const unchanged = () =>
    assert.deepEqual(
      [...snapshot(g.dir)].filter(([k, v]) => before.get(k) !== v),
      [],
    );
  let starts = 0;
  const asked = [];
  const token = join(g.root, STORE_REL, "session-token");
  const plain = join(g.root, STORE_REL, "plain.txt");
  mkdirSync(dirname(token), { recursive: true });
  for (const file of [token, plain]) writeFileSync(file, "not a real token");
  const other = join(g.root, "other-studio");
  mkdirSync(other);
  ensureSessionToken(other, { exec: () => ({ status: 0 }) });
  const testHome = join(dirname(previewHome()), "godot-preview-test");
  const marks = {};
  const preview = createGodotPreview({
    repoRoot: g.root,
    gameDir: g.dir,
    bin: () => BIN,
    editorOpen: async () => false,
    session: (o) =>
      godotSession({
        ...o,
        home: testHome,
        start: (s) => {
          starts++;
          const from = performance.now();
          const note = (what) => () => (marks[what] ??= Math.round(performance.now() - from));
          const program = protectedStart({
            ...s,
            onLine(line) {
              if (line.startsWith("Godot Engine")) note("godot")();
              if (line.startsWith("[PREVIEW] ")) asked.push(JSON.parse(line.slice(10)));
              s.onLine(line);
            },
          });
          program.ready.then(note("helper"));
          return program;
        },
      }),
  });
  t.after(() => preview.close());
  const scene = { id: "fox", file: "res://characters/fox.tscn" };
  const timed = async (over = {}) => {
    const began = performance.now();
    const { values, ...rest } = over;
    const r = await preview.draw({
      ...scene,
      extension: "local-wet-coat",
      clip: g.clip,
      seconds: 0.3,
      eye: [6, 3.2, 7],
      target: [0, 1.2, 0.3],
      width: 960,
      height: 720,
      ...rest,
      values: { wetness: 0.4, ...values },
    });
    return { ...r, took: performance.now() - began };
  };
  const good = async (over) => {
    const r = await timed(over);
    assert.equal(r.ok, true, r.error);
    return r;
  };

  const began = performance.now();
  assert.deepEqual(await preview.open(scene), { ok: true });
  t.diagnostic(`start ${Math.round(performance.now() - began)} ms, Godot ${g.version}`);
  const first = await good();
  t.diagnostic(`first picture ${Math.round(first.took)} ms`);
  if (process.env.PD_GODOT_SHOT) writeFileSync(process.env.PD_GODOT_SHOT, first.png);
  assert.deepEqual([first.model, first.project], [g.model, undefined]);
  // Windows may refuse to start the helper program at all. That is the only error there may be.
  assert.match(first.note ?? "ping", /ping|process/i);
  t.diagnostic(`start error: ${first.note ?? "none"}; ${JSON.stringify(marks)}`);
  assert.ok(first.version.startsWith(g.version));
  const mixed = [
    { values: { wetness: 1 } },
    { seconds: 0.7 },
    { clip: "" },
    { eye: [-5, 2, 5] },
    { width: 640, height: 480 },
    {},
  ];
  const repeats = [];
  const seen = new Map();
  for (let i = 0; i < 18; i++) {
    const r = await good(mixed[i % 6]);
    assert.doesNotMatch(r.note ?? "", /keeps something/);
    repeats.push(r.took);
    const was = seen.get(i % 6);
    if (was) assert.ok(was.equals(r.png), `picture ${i} differs from the same request before`);
    seen.set(i % 6, r.png);
  }
  assert.equal(starts, 1);
  t.diagnostic(`further pictures ${spread(repeats)}`);
  assert.equal(new Set([...seen.values()].map(digest)).size, 6, "six requests, six pictures");
  assert.ok(seen.get(5).equals(first.png));
  const refused = await timed({
    values: { trick: "write", token, plain, other: join(other, "session-token") },
  });
  assert.equal(starts, 1);
  t.diagnostic(`a write while drawing: ${refused.ok ? "refused, picture shown" : refused.error}`);
  const errors = asked
    .flatMap((m) => m.errors ?? [])
    .map((e) => e.text)
    .join("; ");
  assert.doesNotMatch(errors, /was not read|was read/);
  unchanged();
  assert.equal(readFileSync(token, "utf8"), "not a real token", "the studio still reads it");
  assert.equal(await preview.close(), true);
  assert.deepEqual(processes(), [], "Godot or its helper program is still there");

  // A new Godot, whose very first picture is the pose that came last above; then an edited shader.
  assert.ok((await good(mixed[1])).png.equals(seen.get(1)), "a fresh start draws the same picture");
  g.put("coat.gdshader", SHADER.replace("0.85, 0.35, 0.1", "0.1, 0.2, 0.9"));
  assert.equal((await good(mixed[1])).png.equals(seen.get(1)), false, "the edited shader shows");
  assert.equal(starts, 3);

  const kept = await good({ values: { trick: "keep" } });
  assert.doesNotMatch(kept.note ?? "", /keeps something/);
  await sleep(300);
  assert.equal((await good({ seconds: 0.5 })).note.endsWith(KEEPS), true);
  assert.equal(starts, 4);
  assert.equal((await timed({ values: { trick: "hang" } })).code, "TOO_LONG");
  assert.deepEqual(processes(), []);
  const crash = await timed({ values: { trick: "crash" } });
  assert.equal(crash.code, "CRASHED", crash.error);
  t.diagnostic(
    `crash noticed after ${Math.round(crash.took)} ms with its start; ${starts} protected starts`,
  );
  assert.equal(starts, 6);
  assert.equal(await preview.close(), true);
  assert.deepEqual(processes(), []);
});
