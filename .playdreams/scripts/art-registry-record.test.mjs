import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex, readEvents, registryPaths } from "./art-registry.mjs";
import {
  actorFromEnv,
  comfyWorkflowFacts,
  GENERATOR_CLIS,
  recordArt,
  relinkArt,
  storeRefBlobs,
} from "./art-registry-record.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const png = (w = 2, h = 2, fill = 7) =>
  encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, fill) });

function repoWith(files = {}) {
  const root = makeTempDir("art-rec-");
  for (const [rel, buf] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), buf);
  }
  return root;
}
const gen = { tool: "jen-generate", provider: "openai", model: "m1", op: "generate" };

test("GENERATOR_CLIS is the frozen list of generator entry points", () => {
  assert.ok(Object.isFrozen(GENERATOR_CLIS));
  assert.ok(GENERATOR_CLIS.includes("jen-generate-cli.mjs"));
  assert.ok(GENERATOR_CLIS.includes("art-studio.mjs"));
  assert.ok(GENERATOR_CLIS.includes("art-gen.mjs"), "the actor gate stamps art-gen commands");
});

test("actorFromEnv maps PD_ART_ACTOR, falls back on CLAUDECODE, copies the session id", () => {
  const cases = [
    [{ PD_ART_ACTOR: "agent:jen" }, { type: "agent", name: "jen", via: "cli" }],
    [{ PD_ART_ACTOR: "persona:civi" }, { type: "persona", name: "civi", via: "cli" }],
    [{ PD_ART_ACTOR: "orchestrator" }, { type: "orchestrator", name: null, via: "cli" }],
    [{ PD_ART_ACTOR: "human:studio-ui" }, { type: "human", name: "studio-ui", via: "studio-ui" }],
    [{ PD_ART_ACTOR: "human:cli" }, { type: "human", name: "cli", via: "cli" }],
    [{ CLAUDECODE: "1" }, { type: "agent", name: "unknown", via: "cli" }],
    [{}, { type: "human", name: "cli", via: "cli" }],
  ];
  for (const [env, want] of cases)
    assert.deepEqual(actorFromEnv(env), { ...want, sessionId: null });
  assert.equal(actorFromEnv({ CLAUDE_CODE_SESSION_ID: "s-1" }).sessionId, "s-1");
});

test("storeRefBlobs writes one blob for two identical base64 refs", () => {
  const root = repoWith();
  const bytes = png();
  const ref = { role: "pose", base64: bytes.toString("base64"), mimeType: "image/png" };
  const out = storeRefBlobs(root, [ref, { ...ref, role: "style" }]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    role: "pose",
    path: null,
    sha256: sha(bytes),
    blob: `blobs/${sha(bytes)}.png`,
    url: null,
    exact: true,
  });
  assert.equal(out[1].blob, out[0].blob);
  assert.deepEqual(readdirSync(registryPaths(root).blobs), [`${sha(bytes)}.png`]);
});

test("a stored ref blob survives its source being overwritten then deleted", () => {
  const root = repoWith({ "art/ref.png": png(2, 2, 9) });
  const src = join(root, "art/ref.png");
  const original = readFileSync(src);
  const [entry] = storeRefBlobs(root, [{ role: "pose", path: src, bytes: original }]);
  assert.equal(entry.path, "art/ref.png");
  writeFileSync(src, png(3, 3, 1));
  rmSync(src);
  const blob = readFileSync(join(registryPaths(root).dir, entry.blob));
  assert.ok(blob.equals(original));
});

test("a URL-only ref is recorded un-fetched and makes the record partial", (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("must never fetch");
  });
  const root = repoWith({ "art/a.png": png() });
  const res = recordArt(root, {
    files: ["art/a.png"],
    origin: "generated",
    generator: gen,
    prompt: { user: "u", sent: "s" },
    refs: [{ role: "style", url: "https://host.test/x.png" }],
  });
  assert.ok(res.artId);
  const rec = loadIndex(root).records.get(res.artId);
  assert.deepEqual(rec.refs, [
    {
      role: "style",
      path: null,
      sha256: null,
      blob: null,
      url: "https://host.test/x.png",
      exact: false,
    },
  ]);
  assert.equal(rec.confidence, "partial");
});

test("comfyWorkflowFacts extracts sorted checkpoint names and a stable sha", () => {
  const wf = {
    3: { class_type: "UNETLoader", inputs: { unet_name: "z-unet.safetensors" } },
    4: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "a-ckpt.safetensors" } },
    5: { class_type: "KSampler", inputs: { seed: 1 } },
  };
  const f = comfyWorkflowFacts(wf);
  assert.deepEqual(f.models, ["a-ckpt.safetensors", "z-unet.safetensors"]);
  assert.match(f.sha256, /^[0-9a-f]{64}$/);
  assert.equal(comfyWorkflowFacts(structuredClone(wf)).sha256, f.sha256);
  assert.deepEqual(comfyWorkflowFacts({ 1: { inputs: {} } }).models, []);
});

test("recordArt writes one created event whose prompt.sent is byte-identical", () => {
  const root = repoWith({ "art/hero.png": png(4, 3) });
  const sent = `a knight, ünïcödé, ${"long ".repeat(400)}\n tail`;
  const res = recordArt(root, {
    files: [join(root, "art/hero.png")],
    origin: "generated",
    generator: gen,
    prompt: { user: "a knight", sent },
    cost: { estUsd: null, actualUsd: null, basis: "unknown", costEventId: "ev-1" },
  });
  const { events } = readEvents(root);
  assert.equal(events.length, 1);
  const ev = events[0];
  assert.equal(ev.type, "created");
  assert.equal(ev.artId, res.artId);
  assert.equal(ev.prompt.sent, sent);
  assert.equal(ev.prompt.sha256, sha(Buffer.from(sent)));
  assert.equal(ev.provenance, "recorded");
  assert.equal(ev.confidence, "exact");
  assert.equal(ev.file.path, "art/hero.png");
  assert.equal(ev.file.w, 4);
  assert.equal(ev.cost.estUsd, null);
  assert.equal(ev.cost.basis, "unknown");
});

test("recordArt never serialises credentials smuggled into its input", () => {
  const root = repoWith({ "art/a.png": png() });
  const SECRET = "sk-SUPERSECRET-123";
  const res = recordArt(root, {
    files: ["art/a.png"],
    origin: "generated",
    apiKey: SECRET,
    authorization: `Bearer ${SECRET}`,
    headers: { Authorization: `Bearer ${SECRET}` },
    generator: { ...gen, apiKey: SECRET, params: { size: "1x1", headers: { auth: SECRET } } },
    prompt: { user: "u", sent: "s", apiKey: SECRET },
    refs: [{ role: "pose", base64: png().toString("base64"), apiKey: SECRET }],
    cost: { estUsd: 1, basis: "table", authorization: SECRET },
    source: { url: "https://x.test", token: SECRET, apiKey: SECRET },
  });
  assert.ok(res.artId, `record still written (error: ${res.error})`);
  const raw = readFileSync(registryPaths(root).events, "utf8");
  assert.equal(raw.includes(SECRET), false);
});

test("failure tier 2: registry dir is a regular file -> fallback journal, no throw", () => {
  const root = repoWith({ "art/a.png": png() });
  const paths = registryPaths(root);
  mkdirSync(join(paths.dir, ".."), { recursive: true });
  writeFileSync(paths.dir, "not a dir");
  const res = recordArt(root, { files: ["art/a.png"], origin: "generated", generator: gen });
  assert.equal(res.artId, null);
  assert.ok(res.error);
  const lines = readFileSync(paths.fallbackFailures, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.equal(line.code, res.error);
  assert.deepEqual(line.files, ["art/a.png"]);
  assert.equal(line.tool, "jen-generate");
  assert.ok(line.at && line.message);
});

test("failure tier 3: both journals unwritable -> one stderr line, no throw", () => {
  const root = repoWith({ "art/a.png": png() });
  const paths = registryPaths(root);
  mkdirSync(join(paths.dir, ".."), { recursive: true });
  writeFileSync(paths.dir, "not a dir");
  const boom = () => {
    throw Object.assign(new Error("EACCES"), { code: "EACCES" });
  };
  const fsLike = { ...nodeFs, appendFileSync: boom, writeFileSync: boom };
  const said = [];
  const res = recordArt(root, {
    files: ["art/a.png"],
    origin: "generated",
    generator: gen,
    fsLike,
    stderr: (l) => said.push(l),
  });
  assert.equal(res.artId, null);
  assert.ok(res.error);
  assert.equal(said.length, 1);
  assert.match(said[0], /art-registry/);
  assert.equal(existsSync(paths.fallbackFailures), false);
  const thrower = () => {
    throw new Error("stderr closed");
  };
  const res2 = recordArt(root, {
    files: ["art/a.png"],
    origin: "generated",
    generator: gen,
    fsLike,
    stderr: thrower,
  });
  assert.equal(res2.artId, null);
});

test("several files with kind:set become one set record with per-member sha256", () => {
  const a = png(2, 2, 1);
  const b = png(2, 2, 2);
  const root = repoWith({ "art/f/0.png": a, "art/f/1.png": b });
  const res = recordArt(root, {
    files: ["art/f/0.png", "art/f/1.png"],
    kind: "set",
    origin: "rendered",
    generator: { tool: "blender-sprites", provider: "blender", model: "x", op: "render" },
  });
  const rec = loadIndex(root).records.get(res.artId);
  assert.equal(rec.file.kind, "set");
  assert.deepEqual(
    rec.file.members.map((m) => [m.path, m.sha256]),
    [
      ["art/f/0.png", sha(a)],
      ["art/f/1.png", sha(b)],
    ],
  );
});

test("relinkArt re-probes sha and moves the path", () => {
  const root = repoWith({ "art/a.png": png(2, 2) });
  const { artId } = recordArt(root, { files: ["art/a.png"], origin: "generated", generator: gen });
  const moved = png(5, 6, 3);
  mkdirSync(join(root, "Game/art"), { recursive: true });
  writeFileSync(join(root, "Game/art/a.png"), moved);
  assert.equal(relinkArt(root, { artId, path: "Game/art/a.png" }), true);
  const rec = loadIndex(root).records.get(artId);
  assert.equal(rec.file.path, "Game/art/a.png");
  assert.equal(rec.file.sha256, sha(moved));
  assert.equal(rec.file.w, 5);
  assert.equal(relinkArt(root, { artId: "a-nope", path: "Game/art/a.png" }), false);
  assert.equal(relinkArt(root, { artId, path: "missing.png" }), false);
});
