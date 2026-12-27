// The Unity preview bridge against a fake relay: one call and one render per request, the latest
// request wins, and every failure says why. No editor, no network, no CLI.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { createCharacterPreview } from "./character-preview.mjs";

const MODERN = new Set(["csharp-exec", "rql-query"]);
const OLD = new Set(["script-execute", "reflection-method-call", "editor-application-get-state"]);
const PNG = Buffer.from("picture");
const WANTED = {
  prefab: "Assets/Characters/fox.prefab",
  extension: "local-cloak-weather",
  values: { wind: 0.8 },
  clip: "Walk",
  seconds: 0.5,
  eye: [0, 1, 5],
  target: [0, 1, 0],
  width: 640,
  height: 480,
};
const ok = (data = {}) => ({ kind: "success", data });
const later = (ms) => new Promise((done) => setTimeout(done, ms));

/** A relay with an editor behind it. `run(files, request)` stands in for RenderFile. */
function bridge({ listed = MODERN, state = { isPlaying: false, isCompiling: false }, run, reply, packaged = true, gone = () => false, ...more } = {}) {
  const project = makeTempDir("preview-project-");
  const dir = join(makeTempDir("preview-tmp-"), "p");
  if (packaged) {
    const editor = join(project, "Packages/com.playdreams.characters/Editor");
    mkdirSync(editor, { recursive: true });
    writeFileSync(join(editor, "CharacterPreview.cs"), "");
  }
  const calls = [];
  const drawn = [];
  // What Unity does: claim, draw, answer in one step.
  const unity = (files, answer = {}) => {
    try {
      writeFileSync(`${files.in}.claim`, "", { flag: "wx" });
    } catch {
      return false;
    }
    const request = JSON.parse(readFileSync(files.in, "utf8"));
    drawn.push(request);
    const result = { id: request.id, ok: true, model: "a".repeat(64), clip: request.clip, seconds: request.seconds, unity: "6000.3.1f1", ...answer };
    if (result.ok) writeFileSync(request.png, answer.bytes ?? PNG);
    writeFileSync(files.out, JSON.stringify(result));
    return true;
  };
  const preview = createCharacterPreview({
    project,
    dir,
    gone,
    pollMs: 5,
    listTools: async () => listed,
    async callTool(tool, args, opts) {
      calls.push({ tool, args, opts });
      if (tool === "rql-query" || tool === "editor-application-get-state") {
        const now = typeof state === "function" ? state() : state;
        return now ? ok(now) : { kind: "failure", reason: "timeout" };
      }
      if (tool === "unity-tool-list") return { kind: "failure", reason: "connection-refused" };
      const paths = args.csharpCode ? [...args.csharpCode.matchAll(/"([^"]*)"/g)].map((m) => m[1]) : args.inputParameters.map((p) => p.value);
      const files = { in: paths[0], out: paths[1] };
      await run?.(files, unity);
      if (!run) unity(files);
      return reply?.() ?? ok();
    },
    ...more,
  });
  const renders = () => calls.filter((c) => !/query|get-state/.test(c.tool));
  return { preview, calls, drawn, renders, unity, dir, project };
}

test("a picture comes back with the model and clip that Unity drew, and leaves no file", async () => {
  const b = bridge();
  const r = await b.preview.draw(WANTED);
  assert.equal(r.ok, true);
  assert.deepEqual(r.png, PNG);
  assert.deepEqual([r.model, r.clip, r.seconds, r.unity], ["a".repeat(64), "Walk", 0.5, "6000.3.1f1"]);
  const [{ id: _id, png: _png, ...sent }] = b.drawn;
  assert.deepEqual(sent, { ...WANTED, version: 2, project: resolve(b.project), values: '{"wind":0.8}' });
  assert.deepEqual(readdirSync(b.dir), []);
});

test("from 1.0 on one fixed line of C# goes through csharp-exec, before it the reflection tool", async () => {
  const modern = bridge();
  await modern.preview.draw({ ...WANTED, extension: 'x"); Evil(); ("' });
  const [call] = modern.renders();
  assert.equal(call.tool, "csharp-exec");
  assert.equal(call.args.isMethodBody, true);
  assert.match(call.args.csharpCode, /^PlayDreams\.Characters\.Editor\.CharacterPreview\.RenderFile\("[^"\\]+\.json", "[^"\\]+\.out\.json"\);$/);
  assert.equal(call.opts.timeoutMs, 8000);
  const old = bridge({ listed: OLD });
  assert.equal((await old.preview.draw(WANTED)).ok, true);
  const [reflected] = old.renders();
  assert.equal(reflected.tool, "reflection-method-call");
  assert.deepEqual(reflected.args.filter, { Namespace: "PlayDreams.Characters.Editor", TypeName: "CharacterPreview", MethodName: "RenderFile" });
  assert.deepEqual(reflected.args.inputParameters.map((p) => p.name), ["inPath", "outPath"]);
});

test("a closed, silent or compiling editor and an old package each say so, and nothing is sent", async () => {
  for (const [options, code, text] of [
    [{ gone: () => true }, "EDITOR_CLOSED", /not open/],
    [{ listed: null }, "EDITOR_CLOSED", /not open/],
    [{ state: null }, "NO_ANSWER", /compiling or importing/],
    [{ state: { isPlaying: false, isCompiling: true } }, "COMPILING", /compiling/],
    [{ packaged: false }, "OLD_PACKAGE", /missing or too old.*Ask Claude to update it\.$/],
  ]) {
    const b = bridge(options);
    const r = await b.preview.draw(WANTED);
    assert.deepEqual([r.ok, r.code], [false, code]);
    assert.match(r.error, text);
    if (code === "OLD_PACKAGE") assert.match(r.detail, /characters-engine\.mjs install$/);
    assert.equal(b.renders().filter((c) => c.tool !== "unity-tool-list").length, 0, code);
  }
});

test("Unity's own reason is passed on, with what was changed", async () => {
  const answer = { ok: false, code: "CHANGED", error: "shared", changed: ["coat (Assets/coat.mat)"] };
  const b = bridge({ run: (files, unity) => unity(files, answer) });
  assert.deepEqual(await b.preview.draw(WANTED), answer);
});

test("an editor with another project open is told which one is meant, and its refusal is shown", async () => {
  const other = makeTempDir("other-project-");
  const b = bridge({
    run(files, unity) {
      const { project } = JSON.parse(readFileSync(files.in, "utf8"));
      unity(files, project === other ? {} : { ok: false, code: "WRONG_PROJECT", error: "another project" });
    },
  });
  const r = await b.preview.draw(WANTED);
  assert.deepEqual([r.ok, r.code, r.png], [false, "WRONG_PROJECT", undefined]);
  assert.equal(b.drawn[0].project, resolve(b.project));
});

test("a call that the plugin refuses is not drawn later", async () => {
  let files;
  const b = bridge({ run: (f) => { files = f; }, reply: () => ({ kind: "failure", reason: "http-error", httpStatus: 422, data: "error CS0234" }) });
  const r = await b.preview.draw(WANTED);
  assert.equal(r.code, "REFUSED");
  assert.match(r.error, /CS0234/);
  assert.equal(existsSync(files.in), false);
});

test("a second delivery of the same call draws nothing", async () => {
  const again = [];
  const b = bridge({ run(files, unity) { again.push(unity(files), unity(files)); } });
  assert.equal((await b.preview.draw(WANTED)).ok, true);
  assert.deepEqual(again, [true, false]);
  assert.equal(b.drawn.length, 1);
});

test("a slow render runs once: its late picture is thrown away and the next request works", async () => {
  let finish;
  let turn = 0;
  const b = bridge({
    state: () => (finish ? null : { isPlaying: false, isCompiling: false }),
    run(files, unity) {
      if (turn++) return unity(files);
      writeFileSync(`${files.in}.claim`, "", { flag: "wx" }); // Unity has begun
      finish = () => {
        finish = null;
        writeFileSync(files.out, JSON.stringify({ id: "late", ok: true }));
      };
    },
    reply: () => (finish ? { kind: "failure", reason: "timeout" } : ok()),
  });
  const slow = await b.preview.draw(WANTED);
  assert.equal(slow.code, "BUSY");
  assert.match(slow.error, /still working/);
  let settled = false;
  const newer = b.preview.draw({ ...WANTED, seconds: 0.75 }).then((r) => { settled = true; return r; });
  await later(40);
  assert.equal(settled, false, "the slot is still taken");
  assert.equal(b.renders().length, 1, "the timed-out call is never sent again");
  finish();
  const r = await newer;
  assert.deepEqual([r.ok, r.seconds], [true, 0.75]);
  assert.equal(b.renders().length, 2);
  assert.deepEqual(readdirSync(b.dir), []);
});

test("a timed-out call that Unity never began is given up, so a late delivery draws nothing", async () => {
  const seen = [];
  const b = bridge({ run: (files) => { seen.push(files); }, reply: () => (seen.length === 1 ? { kind: "failure", reason: "timeout" } : ok()) });
  assert.equal((await b.preview.draw(WANTED)).code, "BUSY");
  await later(20);
  assert.equal(existsSync(seen[0].in), false);
  assert.throws(() => b.unity(seen[0]), /ENOENT/);
  assert.equal(b.drawn.length, 0);
});

test("after a timeout an answer from the editor also frees the slot", async () => {
  let turn = 0;
  const b = bridge({
    run(files, unity) {
      if (turn++) return unity(files);
      writeFileSync(`${files.in}.claim`, "", { flag: "wx" }); // begun, then lost in a script reload
    },
    reply: () => (turn === 1 ? { kind: "failure", reason: "connection-reset" } : ok()),
  });
  assert.equal((await b.preview.draw(WANTED)).code, "BUSY");
  assert.equal((await b.preview.draw(WANTED)).ok, true);
});

test("only the newest waiting request is drawn", async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  const b = bridge({ async run(files, unity) { await gate; unity(files); } });
  const first = b.preview.draw({ ...WANTED, seconds: 1 });
  const second = b.preview.draw({ ...WANTED, seconds: 2 });
  const third = b.preview.draw({ ...WANTED, seconds: 3 });
  assert.equal((await second).code, "REPLACED");
  open();
  assert.deepEqual([(await first).seconds, (await third).seconds], [1, 3]);
  assert.deepEqual(b.drawn.map((r) => r.seconds), [1, 3]);
});

test("a request that waits too long says that Unity is still working", async () => {
  let open;
  const gate = new Promise((done) => { open = done; });
  const b = bridge({ waitMs: 20, async run(files, unity) { await gate; unity(files); } });
  const first = b.preview.draw(WANTED);
  assert.equal((await b.preview.draw(WANTED)).code, "BUSY");
  open();
  assert.equal((await first).ok, true);
  assert.equal(b.drawn.length, 1);
});
