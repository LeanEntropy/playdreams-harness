// The host side of the engine pictures (plan 2026-12-23, Task 9), with a stand-in for the Unity
// bridge: the route's fence, the PNG check, and that only a Unity project loads the bridge.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  CLOAK,
  project,
  WET_COAT,
} from "../studio-plugins/characters/tests/extension-fixtures.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { enginePreview } from "./characters-extension-preview.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { encodePng } from "./png-codec.mjs";
import { projectRoutes } from "./project-tabs.mjs";

const picture = (width, height) =>
  encodePng({ width, height, data: Buffer.alloc(width * height * 4, 200) });
const ASK = {
  id: "fox",
  label: "Cloak",
  file: "Assets/Characters/fox.prefab",
  extension: CLOAK.id,
};

function unity(answer) {
  const p = project("unity");
  const asked = [];
  const loads = [];
  const preview = enginePreview(p.root, "unity", {
    load: async () => {
      loads.push(1);
      return {
        createCharacterPreview: ({ project: dir }) => ({
          draw: async (r) => {
            asked.push({ dir, r });
            return typeof answer === "function" ? answer(r) : answer;
          },
        }),
      };
    },
  });
  return { p, asked, loads, preview };
}

test("only a Unity project has a Unity preview, and nothing loads before the first picture", async () => {
  assert.equal(enginePreview("x", "web"), null);
  const u = unity((r) => ({
    ok: true,
    png: picture(r.width, r.height),
    model: "m",
    unity: "6000.3",
  }));
  assert.equal(u.loads.length, 0);
  assert.equal(enginePreview(u.p.root, "unity"), u.preview, "one slot per project, kept");
  const r = await u.preview.draw({ ...ASK, width: 80, height: 64 });
  assert.deepEqual([r.ok, r.version, r.unity, r.model], [true, "6000.3", undefined, "m"]);
  assert.equal(u.asked[0].r.prefab, ASK.file);
  assert.match(u.asked[0].dir.replaceAll("\\", "/"), /\/Game$/);
  assert.equal("file" in u.asked[0].r || "id" in u.asked[0].r, false);
  await u.preview.draw({ ...ASK, width: 80, height: 64 });
  assert.equal(u.loads.length, 1);
});

test("a picture that is damaged, only a header or another size is refused", async () => {
  const good = picture(80, 64);
  for (const png of [
    Buffer.from("no"),
    good.subarray(0, 40),
    good.subarray(0, 60),
    picture(80, 65),
  ]) {
    const r = await unity({ ok: true, png }).preview.draw({ ...ASK, width: 80, height: 64 });
    assert.deepEqual([r.ok, r.code], [false, "BAD_PICTURE"]);
    assert.match(r.error, /^Unity sent no usable picture: /);
  }
});

test("a missing bridge is a reason, not a crash", async () => {
  const p = project("unity");
  const preview = enginePreview(p.root, "unity", { load: () => Promise.reject(Error("gone")) });
  assert.equal((await preview.draw({ ...ASK, width: 80, height: 64 })).code, "NO_BRIDGE");
});

const TOKEN = "t".repeat(64);
const studio = (root) => ({
  repoRoot: root,
  port: 47125,
  token: TOKEN,
  projectGeneration: "g1",
  projectLive: () => true,
});

test("the page's request is fenced like a write, and the tool needs its linked checkout", async () => {
  const u = unity({ ok: false, code: "EDITOR_CLOSED", error: "Unity editor is not open." });
  const { p } = u;
  execFileSync("git", ["init", "-q", p.root], { windowsHide: true });
  p.fox();
  p.add(CLOAK);
  const route = projectRoutes.get("POST plugin/characters/extension-preview");
  const send = (over = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ id: "fox", extension: CLOAK.id }))]);
    const headers = {
      "x-sprite-studio-token": TOKEN,
      host: "127.0.0.1:47125",
      origin: "http://127.0.0.1:47125",
      "content-type": "application/json",
      "x-pd-generation": "g1",
      "x-pd-edit-target": resolveWriteTarget(p.root, { workdir: p.root }).checkoutId,
      ...over,
    };
    const url = "/api/art-studio/plugin/characters/extension-preview";
    return Promise.resolve(
      route(
        Object.assign(req, { method: "POST", url, headers }),
        studio(p.root),
        new URLSearchParams(),
      ),
    ).catch((e) => ({ refused: e.message }));
  };
  for (const over of [
    { "x-sprite-studio-token": "" },
    { origin: "https://invalid.example" },
    { "x-pd-generation": "old" },
    { "x-pd-edit-target": undefined },
    { "x-pd-edit-target": "w-000000000000" },
  ]) {
    const r = await send(over);
    assert.notEqual(r?.ok, true, JSON.stringify(over));
    assert.notEqual(r?.code, "NOT_PUBLISHED", JSON.stringify(over));
  }
  assert.equal((await send()).code, "NOT_PUBLISHED", "past the fence, before the engine");
  const run = (args, over = {}) =>
    invoke(
      "char_extension_preview",
      args,
      { via: "mcp", linkId: "lnk_test", ...over },
      {
        deps: { studio: studio(p.root) },
      },
    );
  const args = { id: "fox", extension: CLOAK.id, workdir: p.root };
  assert.equal((await run(args)).code, "NOT_PUBLISHED");
  await assert.rejects(run(args, { linkId: undefined }));
  assert.equal(u.asked.length, 0);
});

test("one Godot at a time: another project's page closes the last one", async () => {
  const log = [];
  const make = () => {
    const p = project("godot");
    const load = async () => ({
      createGodotPreview: ({ repoRoot, gameDir }) => {
        assert.equal(gameDir, `${repoRoot}${sep}Game`);
        const say = (what) => async () => {
          log.push([what, repoRoot]);
          return { ok: true };
        };
        return { open: say("open"), leave: say("leave"), close: say("close"), draw: say("draw") };
      },
    });
    return { root: p.root, preview: enginePreview(p.root, "godot", { load }) };
  };
  const a = make();
  await a.preview.leave();
  assert.deepEqual(log, [], "leaving a tab that started nothing loads nothing");
  await a.preview.open({});
  const b = make();
  await b.preview.open({});
  const once = log.filter((row, i) => String(row) !== String(log[i - 1])); // asked again until it is gone
  assert.deepEqual(once, [
    ["open", a.root],
    ["close", a.root],
    ["open", b.root],
  ]);
});

test("the next project waits until the last one's Godot is gone", async () => {
  const log = [];
  let release;
  const gone = new Promise((r) => (release = () => r(true)));
  const make = (close) => {
    const p = project("godot");
    const load = async () => ({
      createGodotPreview: () => ({
        open: async () => {
          log.push("open");
          return { ok: true };
        },
        draw: async () => ({ ok: false, code: "DREW" }),
        close,
      }),
    });
    return enginePreview(p.root, "godot", { load });
  };
  await make(() => gone).open({});
  const b = make(async () => true);
  const opened = b.open({});
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log, ["open"]);
  release();
  await opened;
  assert.deepEqual(log, ["open", "open"]);
  let closes = false;
  await make(async () => closes).open({});
  const d = make(async () => true);
  assert.equal((await d.draw({ width: 64, height: 64 })).code, "STUCK");
  closes = true;
  assert.equal((await d.draw({ width: 64, height: 64 })).code, "DREW", "asked again, not stuck");
});

test("the page may ready Godot without an edit target, and an old page may not", async () => {
  const p = project("godot");
  const route = projectRoutes.get("POST plugin/characters/extension-engine");
  const send = (body, over = {}) => {
    const headers = {
      "x-sprite-studio-token": TOKEN,
      host: "127.0.0.1:47125",
      origin: "http://127.0.0.1:47125",
      "content-type": "application/json",
      "x-pd-generation": "g1",
      ...over,
    };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: "POST",
      url: "/api/art-studio/plugin/characters/extension-engine",
      headers,
    });
    return Promise.resolve(route(req, studio(p.root), new URLSearchParams())).catch(() => null);
  };
  assert.deepEqual(await send({ open: false }), { ok: true });
  assert.deepEqual(await send({ open: true, id: "nobody" }), { ok: true });
  assert.equal(await send({ open: "yes" }), null);
  assert.equal(await send({ open: true, scene: "res://x.tscn" }), null, "the page names no scene");
  assert.equal(await send({ open: true }, { "x-pd-generation": "old" }), null);
  assert.equal(await send({ open: true }, { origin: "https://invalid.example" }), null);
});

test("a three.js project says that it has no engine pictures", async () => {
  const p = project();
  p.fox();
  p.add(WET_COAT);
  const r = await invoke(
    "char_extension_preview",
    { id: "fox", extension: WET_COAT.id, workdir: p.root },
    { via: "mcp", linkId: "lnk_test" },
    { deps: { studio: studio(p.root) } },
  );
  assert.equal(r.code, "NO_PREVIEW");
  assert.equal(existsSync(`${p.root}/.playdreams/var`), false, "and writes nothing");
  assert.doesNotMatch(
    readFileSync(new URL("./characters-extension-preview.mjs", import.meta.url), "utf8"),
    /from ".*mcp-wrap/,
  );
});
