import assert from "node:assert/strict";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  appendEvent,
  foldEvents,
  loadIndex,
  newArtId,
  readEvents,
  registryPaths,
  validateEvent,
} from "./art-registry.mjs";
import { spawn } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const { mkdirSync, readdirSync, readFileSync, writeFileSync } = fs;
const HERE = dirname(fileURLToPath(import.meta.url));
const root = () => makeTempDir("art-reg-");
const sha = (c) => c.repeat(64);
const file = (path, s = sha("a"), extra = {}) => ({ path, sha256: s, bytes: 10, ...extra });
const created = (artId, path, extra = {}) => ({
  type: "created",
  artId,
  file: file(path),
  origin: "generated",
  ...extra,
});
const at = (i) => `2026-11-14T00:00:0${i}.000Z`;
const codeOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.code;
  }
  return null;
};

describe("validateEvent", () => {
  it("rejects bad types, missing sha, bad origin, bad cost basis", () => {
    assert.equal(
      codeOf(() => validateEvent({ type: "purged", artId: "a-1-abcdef" })),
      "BAD_EVENT",
    );
    // `deleted` / `restored` (plan 2026-11-20 D1) need the path and the trash entry.
    assert.equal(
      codeOf(() => validateEvent({ type: "deleted", artId: "a-1-abcdef", path: "x.png" })),
      "BAD_FIELD",
    );
    const noSha = { type: "created", artId: "a-1-abcdef", file: { path: "x.png" } };
    noSha.origin = "generated";
    assert.equal(
      codeOf(() => validateEvent(noSha)),
      "BAD_FIELD",
    );
    assert.equal(
      codeOf(() => validateEvent(created("a-1", "x.png", { origin: "ai" }))),
      "BAD_FIELD",
    );
    const badCost = created("a-1", "x.png", { cost: { basis: "guess" } });
    assert.equal(
      codeOf(() => validateEvent(badCost)),
      "BAD_FIELD",
    );
    const enrichBad = { type: "enriched", artId: "a-1", fields: { cost: { basis: "guess" } } };
    assert.equal(
      codeOf(() => validateEvent(enrichBad)),
      "BAD_FIELD",
    );
    const secret = created("a-1", "x.png", { generator: { tool: "t", apiKey: "sk-x" } });
    assert.equal(
      codeOf(() => validateEvent(secret)),
      "BAD_FIELD",
    );
    assert.doesNotThrow(() => validateEvent(created("a-1", "x.png", { cost: { basis: "table" } })));
  });
  it("newArtId has the a-<base36>-<6 hex> shape", () => {
    assert.match(newArtId(), /^a-[0-9a-z]+-[0-9a-f]{6}$/);
    assert.equal(
      newArtId(36, () => "abcdef"),
      "a-10-abcdef",
    );
  });
});

describe("appendEvent / readEvents", () => {
  it("round-trips two events and returns the byte offset", () => {
    const r = root();
    appendEvent(r, created("a-1", "x.png"), { now: () => at(1) });
    appendEvent(r, created("a-2", "y.png"), { now: () => at(2) });
    const { events, offset } = readEvents(r);
    assert.deepEqual(
      events.map((e) => [e.artId, e.at]),
      [
        ["a-1", at(1)],
        ["a-2", at(2)],
      ],
    );
    assert.equal(offset, fs.statSync(registryPaths(r).events).size);
    assert.equal(readEvents(r, { fromOffset: offset }).events.length, 0);
  });
  it("keeps a 100 KB prompt byte-identical on one line", () => {
    const r = root();
    const big = 'pé\n"x'.repeat(25_000);
    appendEvent(r, created("a-1", "x.png", { prompt: { user: big, sent: big } }));
    const raw = readFileSync(registryPaths(r).events, "utf8");
    assert.equal(raw.split("\n").filter(Boolean).length, 1);
    assert.equal(readEvents(r).events[0].prompt.sent, big);
  });
  it("skips and counts an unparseable line without failing", () => {
    const r = root();
    appendEvent(r, created("a-1", "x.png"));
    fs.appendFileSync(registryPaths(r).events, "{not json\n");
    appendEvent(r, created("a-2", "y.png"));
    const out = readEvents(r);
    assert.equal(out.events.length, 2);
    assert.equal(out.skipped, 1);
    assert.equal(loadIndex(r).records.size, 2);
  });
  it("sequential appends under the lock never interleave", () => {
    const r = root();
    for (let i = 0; i < 30; i++) appendEvent(r, created(`a-${i}`, `f${i}.png`));
    const lines = readFileSync(registryPaths(r).events, "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 30);
    for (const l of lines) assert.doesNotThrow(() => JSON.parse(l));
  });
});

describe("foldEvents", () => {
  it("relinked moves file.path; enriched merges without dropping fields", () => {
    const m = foldEvents([
      { ...created("a-1", "old.png", { label: "hero" }), at: at(1) },
      { type: "relinked", artId: "a-1", file: { path: "new.png" }, at: at(2) },
      {
        type: "enriched",
        artId: "a-1",
        fields: { assetKey: "hero", cost: { estUsd: 1 } },
        at: at(3),
      },
    ]);
    const rec = m.get("a-1");
    assert.equal(rec.file.path, "new.png");
    assert.equal(rec.file.sha256, sha("a"));
    assert.equal(rec.label, "hero");
    assert.equal(rec.assetKey, "hero");
    assert.equal(rec.cost.estUsd, 1);
    assert.equal(rec.origin, "generated");
    assert.equal(rec.createdAt, at(1));
    assert.equal(rec.updatedAt, at(3));
  });
  it("observed with supersedes keeps both and marks the old record", () => {
    const m = foldEvents([
      { ...created("a-1", "x.png"), at: at(1) },
      {
        type: "observed",
        artId: "a-2",
        file: file("x.png", sha("b")),
        origin: "unknown",
        supersedes: "a-1",
        at: at(2),
      },
    ]);
    assert.equal(m.size, 2);
    assert.equal(m.get("a-1").supersededBy, "a-2");
    assert.equal(m.get("a-2").supersedes, "a-1");
    assert.equal(m.get("a-2").origin, "unknown");
  });
});

describe("loadIndex", () => {
  it("folds only the appended tail and rebuilds on a replaced shorter file", () => {
    const r = root();
    appendEvent(r, created("a-1", "x.png"));
    appendEvent(r, created("a-2", "y.png"));
    assert.equal(loadIndex(r).folded, 2);
    appendEvent(r, created("a-3", "z.png"));
    const second = loadIndex(r);
    assert.equal(second.folded, 1);
    assert.equal(second.records.size, 3);
    assert.equal(loadIndex(r).folded, 0);
    const p = registryPaths(r).events;
    writeFileSync(p, `${JSON.stringify({ ...created("a-9", "q.png"), at: at(1) })}\n`);
    const rebuilt = loadIndex(r);
    assert.deepEqual([...rebuilt.records.keys()], ["a-9"]);
  });
  it("maps a set's member paths to the set record with each member's sha", () => {
    const r = root();
    const members = [
      { path: "art/run/0.png", sha256: sha("c") },
      { path: "art/run/1.png", sha256: sha("d") },
    ];
    appendEvent(
      r,
      created("a-s", "art/run", { file: file("art/run", sha("e"), { kind: "set", members }) }),
    );
    const idx = loadIndex(r, { platform: "linux" });
    assert.equal(idx.byPath.get("art/run/1.png").artId, "a-s");
    assert.equal(idx.byPath.get("art/run").artId, "a-s");
    assert.deepEqual(idx.byMember.get("art/run/0.png"), { artId: "a-s", sha256: sha("c") });
    assert.equal(idx.bySha.get(sha("e"))[0].artId, "a-s");
  });
  it("byPath is case-insensitive on win32 only", () => {
    const r = root();
    appendEvent(r, created("a-1", "Game/Art/Hero.png"));
    assert.equal(loadIndex(r, { platform: "win32" }).byPath.get("game/art/hero.png")?.artId, "a-1");
    const posix = loadIndex(r, { platform: "linux" });
    assert.equal(posix.byPath.get("game/art/hero.png"), undefined);
    assert.equal(posix.byPath.get("Game/Art/Hero.png").artId, "a-1");
  });
  it("survives a racing publisher whose rename wins", () => {
    const r = root();
    const paths = registryPaths(r);
    appendEvent(r, created("a-1", "x.png"));
    loadIndex(r);
    const stale = readFileSync(paths.index, "utf8");
    appendEvent(r, created("a-2", "y.png"));
    appendEvent(r, created("a-3", "z.png"));
    const fsLike = {
      ...fs,
      renameSync() {
        writeFileSync(paths.index, stale);
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      },
    };
    const out = loadIndex(r, { fsLike });
    assert.equal(out.records.size, 3);
    assert.deepEqual(
      readdirSync(paths.dir).filter((n) => n.endsWith(".tmp")),
      [],
    );
    const next = loadIndex(r);
    assert.equal(next.records.size, 3);
    assert.equal(next.folded, 2);
  });
  it("two processes loading and appending concurrently never fail", async () => {
    const r = root();
    const script = join(r, "worker.mjs");
    mkdirSync(dirname(script), { recursive: true });
    const lib = pathToFileURL(join(HERE, "art-registry.mjs")).href;
    writeFileSync(
      script,
      [
        `import { appendEvent, loadIndex } from ${JSON.stringify(lib)};`,
        "const [root, tag] = process.argv.slice(2);",
        "for (let i = 0; i < 20; i++) {",
        "  appendEvent(root, { type: 'created', artId: 'a-' + tag + '-' + i, origin: 'generated',",
        "    file: { path: tag + '/' + i + '.png', sha256: 'f'.repeat(64) } });",
        "  loadIndex(root);",
        "}",
      ].join("\n"),
    );
    const run = (tag) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, r, tag], {
          harnessChild: true,
          stdio: ["ignore", "ignore", "pipe"],
        });
        let err = "";
        child.stderr.on("data", (d) => {
          err += d;
        });
        child.on("close", (code) => resolve({ code, err }));
      });
    const results = await Promise.all([run("p"), run("q")]);
    for (const res of results) assert.equal(res.code, 0, res.err);
    assert.equal(loadIndex(r).records.size, 40);
  });
});
