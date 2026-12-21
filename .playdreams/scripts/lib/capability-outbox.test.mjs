import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ANON_META,
  appendEntries,
  appendWithheld,
  buildRows,
  CAPABILITY_CATEGORY,
  CAPABILITY_OUTBOX,
  CAPABILITY_WITHHELD,
  engineOf,
  parseTrailer,
  readOutbox,
  sendAfterFor,
} from "./capability-outbox.mjs";

const TMP = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".tmp");
const roots = [];
after(() => {
  for (const r of roots) nodeFs.rmSync(r, { recursive: true, force: true });
});
const tmpRoot = () => {
  nodeFs.mkdirSync(TMP, { recursive: true });
  const r = nodeFs.mkdtempSync(join(TMP, "cap-outbox-"));
  roots.push(r);
  return r;
};

const SET_ID = "0123456789abcdef";
const NOW = Date.parse("2026-11-21T15:42:07.123Z");
const HOUR = 3_600_000;
const ENTRY = {
  scope: "general",
  area: "art-studio",
  capability: "Rig-based skeletal animation for generated characters",
  approach: "Bakes 2D sprite sheets from 3D poses at 60fps (eight directions).",
};
const member = (rel, status, churn, lines = churn) => ({ rel, status, churn, lines });
const setOf = (members, rev = 1) => ({ setId: SET_ID, area: "art-studio", rev, members });
const SET = setOf([
  member(".playdreams/scripts/art-rig-bake.mjs", "added", 60),
  member(".playdreams/scripts/art-rig-pose.mjs", "added", 30),
  member(".playdreams/scripts/art-studio-server.mjs", "modified", 12, 300),
]);
const sha = (alg, s) => createHash(alg).update(s).digest("hex");

test("buildRows produces exactly the section 5 keys, one row per entry, i = 1..n", () => {
  const rows = buildRows(SET, [ENTRY, { ...ENTRY, area: "sprites" }], {
    engine: "godot",
    now: NOW,
  });
  assert.equal(rows.length, 2);
  for (const row of rows)
    assert.deepEqual(Object.keys(row).sort(), [
      "category",
      "eventId",
      "fingerprint",
      "observation",
      "severity",
      "suggestion",
      "ts",
    ]);
  assert.equal(rows[0].category, CAPABILITY_CATEGORY);
  assert.equal(rows[0].severity, "info");
  assert.equal(rows[0].observation, `[art-studio] ${ENTRY.capability}`);
  assert.equal(rows[1].observation, `[sprites] ${ENTRY.capability}`);
  assert.equal(
    rows[0].suggestion,
    `${ENTRY.approach} [cap r=${SET_ID} v=1 i=1 files=3 added=2 size=M engine=godot]`,
  );
  assert.match(rows[1].suggestion, / i=2 /);
});

test("ts and ANON_META sentAt are UTC day starts; ANON_META is anonymous", () => {
  const [row] = buildRows(SET, [ENTRY], { engine: "godot", now: NOW });
  assert.equal(row.ts, "2026-11-21T00:00:00.000Z");
  assert.deepEqual(ANON_META("1.200.0", NOW), {
    project: "",
    projectId: "",
    version: "1.200.0",
    sentAt: "2026-11-21T00:00:00.000Z",
  });
});

test("fingerprint and eventId are stable for (setId, rev, i) and differ across revs and indexes", () => {
  const a = buildRows(SET, [ENTRY, ENTRY], { engine: "godot", now: NOW });
  const b = buildRows(SET, [ENTRY, ENTRY], { engine: "web", now: NOW + 5 * 86_400_000 });
  assert.equal(a[0].fingerprint, b[0].fingerprint);
  assert.equal(a[0].eventId, b[0].eventId);
  assert.equal(a[0].fingerprint, sha("sha1", `capability\0${SET_ID}\0${1}\0${1}`));
  assert.equal(a[0].eventId, sha("sha256", `capability\0${SET_ID}\0${1}\0${1}`));
  assert.notEqual(a[0].fingerprint, a[1].fingerprint);
  assert.notEqual(a[0].eventId, a[1].eventId);
  const v2 = buildRows(setOf(SET.members, 2), [ENTRY], { engine: "godot", now: NOW });
  assert.notEqual(v2[0].fingerprint, a[0].fingerprint);
  assert.notEqual(v2[0].eventId, a[0].eventId);
});

test("the trailer round-trips through parseTrailer", () => {
  const [row] = buildRows(setOf(SET.members, 4), [ENTRY, ENTRY], { engine: "unity", now: NOW });
  assert.deepEqual(parseTrailer(row.suggestion), {
    r: SET_ID,
    v: 4,
    i: 1,
    files: 3,
    added: 2,
    size: "M",
    engine: "unity",
  });
  assert.equal(parseTrailer("no trailer here"), null);
  assert.equal(parseTrailer(`${ENTRY.approach} [cap r=zz v=1]`), null);
  assert.equal(parseTrailer(null), null);
});

test("size buckets at 99/100 and 499/500; an unknown engine reads unknown", () => {
  const sizeOf = (churn) =>
    parseTrailer(
      buildRows(setOf([member("a", "added", churn)]), [ENTRY], { engine: "cobol", now: NOW })[0]
        .suggestion,
    );
  assert.equal(sizeOf(99).size, "S");
  assert.equal(sizeOf(100).size, "M");
  assert.equal(sizeOf(499).size, "M");
  assert.equal(sizeOf(500).size, "L");
  assert.equal(sizeOf(10).engine, "unknown");
  // a null churn (base text unavailable) counts the member's lines
  const nullChurn = setOf([{ rel: "a", status: "modified", churn: null, lines: 150 }]);
  const [r] = buildRows(nullChurn, [ENTRY], { engine: "web", now: NOW });
  assert.equal(parseTrailer(r.suggestion).size, "M");
});

test("sendAfterFor stays within 2-26 h for the extremes of the injected random source", () => {
  const calls = [];
  const lo = (min, max) => {
    calls.push([min, max]);
    return min;
  };
  const hi = (_min, max) => max - 1;
  const atLo = Date.parse(sendAfterFor(NOW, lo));
  const atHi = Date.parse(sendAfterFor(NOW, hi));
  assert.equal(atLo, NOW + 2 * HOUR);
  assert.ok(atHi <= NOW + 26 * HOUR && atHi > NOW + 25 * HOUR, String(atHi - NOW));
  assert.deepEqual(calls, [[2 * HOUR, 26 * HOUR + 1]]);
  for (let k = 0; k < 50; k++) {
    const d = Date.parse(sendAfterFor(NOW)) - NOW;
    assert.ok(d >= 2 * HOUR && d <= 26 * HOUR, String(d));
  }
});

test("no row field equals or contains any member path or any member line", () => {
  const root = tmpRoot();
  const files = {
    ".playdreams/scripts/art-rig-bake.mjs":
      "export function bakeRig(skeleton) {\n  return skeleton.bones.map((b) => b.pose);\n}\n",
    ".playdreams/scripts/art-rig-pose.mjs":
      "// poses every bone of the rig for each direction\nconst DIRECTIONS = 8;\n",
    ".playdreams/scripts/art-studio-server.mjs": "app.get('/rig', serveRig);\n",
  };
  const members = [];
  for (const [rel, text] of Object.entries(files)) {
    nodeFs.mkdirSync(dirname(join(root, rel)), { recursive: true });
    nodeFs.writeFileSync(join(root, rel), text);
    members.push(member(rel, "added", text.split("\n").length));
  }
  const rows = buildRows(setOf(members), [ENTRY], { engine: "godot", now: NOW });
  const needles = [];
  for (const [rel, text] of Object.entries(files)) {
    needles.push(
      rel,
      rel.split("/").pop(),
      rel
        .split("/")
        .pop()
        .replace(/\.mjs$/, ""),
    );
    for (const line of text.split("\n")) if (line.trim().length >= 8) needles.push(line.trim());
  }
  for (const row of rows)
    for (const [field, value] of Object.entries(row))
      for (const n of needles)
        assert.ok(!String(value).includes(n), `${field} contains member text ${n}`);
});

test("appendEntries / readOutbox / appendWithheld write one JSON line each under var/tracking", () => {
  const root = tmpRoot();
  assert.deepEqual(readOutbox(root), []);
  const rows = buildRows(SET, [ENTRY, ENTRY], { engine: "godot", now: NOW });
  const sendAfter = sendAfterFor(NOW, (min) => min);
  appendEntries(
    root,
    rows.map((row) => ({ sendAfter, setId: SET_ID, rev: 1, row })),
  );
  appendEntries(root, []);
  const out = readOutbox(root);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { sendAfter, setId: SET_ID, rev: 1, row: rows[0] });
  nodeFs.appendFileSync(join(root, CAPABILITY_OUTBOX), "{not json\n");
  assert.equal(readOutbox(root).length, 2, "a corrupt line is skipped");
  appendWithheld(root, { setId: SET_ID, rev: 1, reason: "[approach] copy: x" }, { now: NOW });
  const lines = nodeFs.readFileSync(join(root, CAPABILITY_WITHHELD), "utf8").trim().split("\n");
  assert.deepEqual(JSON.parse(lines[0]), {
    at: new Date(NOW).toISOString(),
    setId: SET_ID,
    rev: 1,
    reason: "[approach] copy: x",
  });
});

test("engineOf reads the project engine, unknown otherwise", () => {
  const root = tmpRoot();
  assert.equal(engineOf(root), "unknown");
  nodeFs.mkdirSync(join(root, ".playdreams"), { recursive: true });
  nodeFs.writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ engine: "web" }));
  assert.equal(engineOf(root), "web");
});
