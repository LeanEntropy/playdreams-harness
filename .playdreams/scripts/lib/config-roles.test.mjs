// The additive `models` merge (plan Task 2.7, U7).
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installedModelDefaults, mergeConfigRoles, mergeModelsText } from "./config-roles.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LEDGER = '"costLedger": {\r\n    "perDayUsd": 3,\r\n    "models": { "gpt-image": 1 }\r\n  }';
const CRLF = `{\r\n    "engine": "godot",\r\n    "models": {\r\n        "note": "persona roles",\r\n        "game-designer": "sonnet"\r\n    },\r\n    ${LEDGER}\r\n}\r\n`;
const DEFAULTS = { "game-designer": "opus", "art-director": "opus", "growth-lead": "opus" };

test("adds only absent keys, keeps every existing value, indentation, EOL and costLedger bytes", () => {
  const r = mergeModelsText(CRLF, DEFAULTS);
  assert.deepEqual(r.added, ["art-director", "growth-lead"]);
  const j = JSON.parse(r.text);
  assert.equal(j.models["game-designer"], "sonnet", "an existing value is never changed");
  assert.equal(j.models["growth-lead"], "opus");
  assert.match(r.text, /\r\n {8}"growth-lead": "opus"\r\n {4}\},/);
  assert.ok(!/[^\r]\n/.test(r.text), "CRLF throughout");
  assert.ok(r.text.includes(LEDGER), "costLedger bytes untouched");
  assert.equal(
    r.text.replace(/,\r\n {8}"art-director": "opus",\r\n {8}"growth-lead": "opus"/, ""),
    CRLF,
  );
});

test("a second run is a no-op; an unparseable file or one without a models object is skipped", () => {
  const once = mergeModelsText(CRLF, DEFAULTS).text;
  assert.deepEqual(mergeModelsText(once, DEFAULTS), { text: once, added: [] });
  assert.equal(mergeModelsText("{ nope", DEFAULTS).skipped, "unparseable");
  assert.equal(mergeModelsText('{"engine":"web"}', DEFAULTS).skipped, "no models object");
});

test("an inline or empty models object, and a nested `models` key elsewhere, merge correctly", () => {
  const inline = '{"models": {"art-director": "opus"}, "costLedger": {"models": {}}}';
  const r = mergeModelsText(inline, { "growth-lead": "opus" });
  assert.equal(
    r.text,
    '{"models": {"art-director": "opus", "growth-lead": "opus"}, "costLedger": {"models": {}}}',
  );
  const empty = mergeModelsText('{\n  "models": {},\n  "x": 1\n}\n', { "growth-lead": "opus" });
  assert.equal(empty.text, '{\n  "models": {\n    "growth-lead": "opus"\n  },\n  "x": 1\n}\n');
  const later = '{\n  "costLedger": { "models": { "a": 1 } },\n  "models": { "b": "opus" }\n}\n';
  const l = mergeModelsText(later, { c: "opus" });
  assert.deepEqual(JSON.parse(l.text).costLedger, { models: { a: 1 } });
  assert.deepEqual(JSON.parse(l.text).models, { b: "opus", c: "opus" });
});

test("installed personas only: a profile without civi/dani gains nothing for them", () => {
  const root = makeTempDir("config-roles-");
  nodeFs.mkdirSync(join(root, ".playdreams/personas/jen"), { recursive: true });
  nodeFs.writeFileSync(join(root, ".playdreams/personas/jen/agent.md"), "x");
  assert.deepEqual(installedModelDefaults(root), { "art-director": "opus" });
});

test("mergeConfigRoles writes once under the lock (temp + rename), then never again", async () => {
  const root = makeTempDir("config-roles-");
  const p = join(root, ".playdreams/config.json");
  nodeFs.mkdirSync(join(root, ".playdreams"), { recursive: true });
  nodeFs.writeFileSync(p, CRLF);
  const writes = [];
  const fsLike = {
    ...nodeFs,
    writeFileSync: (f, d) => {
      writes.push(f);
      nodeFs.writeFileSync(f, d);
    },
  };
  let locked = 0;
  const lock = (_root, fn) => {
    locked++;
    return fn();
  };
  const a = await mergeConfigRoles(root, { fsLike, defaults: DEFAULTS, lock });
  assert.deepEqual(a, { added: ["art-director", "growth-lead"] });
  assert.equal(locked, 1);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /\.tmp$/);
  const b = await mergeConfigRoles(root, { fsLike, defaults: DEFAULTS, lock });
  assert.deepEqual(b, { added: [] });
  assert.equal(writes.length, 1, "the second run writes nothing");
  assert.equal(locked, 1, "a no-op never takes the lock");
  nodeFs.writeFileSync(p, "{ broken");
  assert.equal(
    (await mergeConfigRoles(root, { fsLike, defaults: DEFAULTS, lock })).skipped,
    "unparseable",
  );
  assert.equal(nodeFs.readFileSync(p, "utf8"), "{ broken");
});
