// The memory file: one entry at a time, a revision per change, off means off. And the matching.
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DESIGN_LOG } from "../paths.mjs";
import {
  addEntry,
  isPractice,
  memoryRel,
  readMemory,
  reviseEntry,
  settleWaiting,
  splitRule,
  switchOff,
  WAITING_MAX,
} from "./agent-memory.mjs";
import { chooseMemory } from "./memory-choose.mjs";
import { INDEX_DIR, indexLog, logIndex, sectionText } from "./memory-log-index.mjs";
import { takeObjections } from "./memory-objections.mjs";
import { selectMemory, stem, TASK_WORDS, taskOf } from "./memory-select.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const proof = { type: "owner", ref: '"x"' };
const D = (o = {}) =>
  E({ kind: "decision", proof: { type: "gate-approved", ref: "gate:B_gdd" }, ...o });
const E = (o = {}) => ({ role: "civi", kind: "ruling", rule: "No lives system.", proof, ...o });
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("add keeps every field; the same rule or origin adds nothing; no proof is refused", () => {
  const root = makeTempDir("mem-");
  const where = {
    for: "levels, difficulty",
    not: ["tutorial"],
    engine: "godot",
    platforms: ["iOS"],
  };
  const { id } = addEntry(
    root,
    E({ reason: "The owner hates waiting.", where, origin: "gate:B#1" }),
  );
  const [e] = readMemory(root, "civi");
  assert.match(id, /^M-civi-[0-9a-f]{6}$/);
  assert.deepEqual(e.where, {
    for: ["levels", "difficulty"],
    not: ["tutorial"],
    engine: "godot",
    platforms: ["ios"],
  });
  assert.deepEqual([e.rev, e.status, e.reason], [1, "active", "The owner hates waiting."]);
  assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(addEntry(root, E({ rule: "no LIVES  system." })).noop, true);
  assert.equal(addEntry(root, E({ rule: "Other words.", origin: "gate:B#1" })).noop, true);
  assert.throws(() => addEntry(root, E({ rule: "New.", proof: null })), /needs proof/);
  assert.throws(() => addEntry(root, E({ role: "nobody" })), /--role must be one of/);
  assert.equal(readMemory(root, "civi").length, 1);
});

test("wrong switches the current revision off at once; a new revision is on again", () => {
  const root = makeTempDir("mem-");
  const { id } = addEntry(root, D());
  assert.deepEqual(switchOff(root, id, "the owner changed it"), { id });
  assert.equal(readMemory(root, "civi")[0].status, "off");
  const again = { id, noop: true, off: "the owner changed it" };
  assert.deepEqual(addEntry(root, D()), again, "the same rule does not come back by itself");
  assert.equal(reviseEntry(root, id, { rule: "Lives only in events." }).rev, 2);
  const [e] = readMemory(root, "civi");
  assert.deepEqual([e.status, e.history[0].offReason], ["active", "the owner changed it"]);
  // The same message read a second time (a resumed agent) must not switch the new revision off.
  assert.equal(switchOff(root, id, "the owner changed it").noop, true);
  assert.equal(switchOff(root, `${id}@1`, "old revision").noop, true);
  assert.equal(switchOff(root, "M-civi-ffffff", "no such").unknown, true);
  assert.throws(() => switchOff(root, "OC-civi-1", "a standing rule"), /not a memory id/);
  assert.deepEqual(switchOff(root, `${id}@2`, "wrong again"), { id });
  assert.deepEqual(switchOff(root, "fk-civi-abc", "not in this game"), { id: "fk-civi-abc" });
});

test("an owner's ruling changes only with the owner's words, and comes back when they say it again", () => {
  const root = makeTempDir("mem-");
  const { id } = addEntry(root, E({ origin: "gate:B#1" }));
  const now = () => readMemory(root, "civi")[0];
  assert.deepEqual(switchOff(root, id, "lives sell better"), { id, objection: true });
  assert.deepEqual([now().status, now().objections[0].reason], ["active", "lives sell better"]);
  const work = { type: "feature-done", ref: "feature:f-1" };
  assert.throws(() => reviseEntry(root, id, { rule: "Lives.", proof: work }), /owner's word/);
  assert.throws(() => addEntry(root, D({ rule: "Lives.", replaces: id })), /owner's word/);
  assert.throws(() => addEntry(root, E({ rule: "Lives.", proof: work })), /owner's word/);
  assert.deepEqual(switchOff(root, id, "they allow lives now", { proof }), { id });
  assert.deepEqual([now().status, now().objections], ["off", undefined]);
  assert.equal(addEntry(root, E({ origin: "gate:B#1" })).noop, true, "an update revives nothing");
  assert.equal(addEntry(root, D()).noop, true, "nor does an agent's proof");
  assert.deepEqual(addEntry(root, E({ origin: "gate:B#2" })), { id });
  assert.deepEqual([now().status, now().rev, now().kind], ["active", 2, "ruling"]);
  switchOff(root, id, "off again", { proof });
  assert.equal(addEntry(root, E({ origin: "gate:B#2" })).noop, true, "each rejection counts once");
  assert.equal(now().status, "off");
});

test("the owner can switch a ruling off again for the same reason", () => {
  const root = makeTempDir("mem-");
  const { id } = addEntry(root, E());
  const status = () => readMemory(root, "civi")[0].status;
  assert.deepEqual(switchOff(root, id, "not now", { proof }), { id });
  addEntry(root, E());
  assert.equal(status(), "active");
  assert.equal(
    switchOff(root, id, "not now").noop,
    true,
    "an agent's old message still does nothing",
  );
  assert.deepEqual(switchOff(root, id, "not now", { proof }), { id });
  assert.equal(status(), "off");
});

test("two objections to one ruling before a Stop are both shown, each once", () => {
  const root = makeTempDir("mem-");
  const { id } = addEntry(root, E());
  switchOff(root, id, "lives sell better");
  switchOff(root, id, "players expect lives");
  const lines = takeObjections(root);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /lives sell better/);
  assert.match(lines[1], /players expect lives/);
  switchOff(root, id, "lives sell better"); // the first message read again
  assert.deepEqual(takeObjections(root), []);
  assert.equal(readMemory(root, "civi")[0].status, "active");
});

test("a byte-order mark hides nothing; an entry without a rule is skipped, not fatal", () => {
  const root = makeTempDir("mem-");
  const line = (o) => JSON.stringify({ id: "M-civi-aaaaaa", rev: 1, status: "active", ...o });
  const text = [
    line({ rule: "First." }),
    line({ id: "M-civi-bbbbbb" }),
    line({ id: "M-civi-cccccc", rule: "Third.", where: { for: "shop" } }),
  ].join("\n");
  put(root, memoryRel("civi"), `\uFEFF${text}\n`);
  assert.deepEqual(
    readMemory(root, "civi").map((e) => [e.rule, e.reason, e.where.for]),
    [
      ["First.", "", undefined],
      ["Third.", "", ["shop"]],
    ],
  );
  const { matched, general } = chooseMemory(root, "civi", { task: ["shop"] });
  assert.match(matched[0].text, /M-civi-cccccc · for: shop\]\n> Third/);
  assert.match(general[0].text, /First/);
});

test("replaces retires the old entry; a damaged line is kept and skipped", () => {
  const root = makeTempDir("mem-");
  const a = addEntry(root, E()).id;
  appendFileSync(join(root, memoryRel("civi")), "<<<<<<< HEAD\n");
  const b = addEntry(root, E({ rule: "Lives only in events.", replaces: a })).id;
  const [old, now] = readMemory(root, "civi");
  assert.deepEqual([old.status, old.replacedBy, now.replaces], ["replaced", b, a]);
  assert.match(readFileSync(join(root, memoryRel("civi")), "utf8"), /<<<<<<< HEAD/);
});

test("waiting entries are bounded and become active only with their proof", () => {
  const root = makeTempDir("mem-");
  const wait = (i) =>
    D({ rule: `Rule ${i}.`, status: "waiting", proof: { type: "waiting", ref: `feature:F-${i}` } });
  for (let i = 0; i < WAITING_MAX + 3; i++) addEntry(root, wait(i));
  assert.equal(readMemory(root, "civi").length, WAITING_MAX);
  const prove = (e) =>
    e.proof.ref === "feature:F-9" ? { type: "feature-done", ref: "F-9" } : null;
  assert.equal(settleWaiting(root, prove).length, 1);
  const on = readMemory(root, "civi").filter((e) => e.status === "active");
  assert.deepEqual(
    on.map((e) => e.rule),
    ["Rule 9."],
  );
});

test("a practice project stores nothing", () => {
  const root = makeTempDir("mem-");
  put(root, ".playdreams/config.json", JSON.stringify({ practiceProject: true }));
  assert.equal(isPractice(root), true);
  assert.deepEqual(addEntry(root, E()), { skipped: "practice" });
  assert.equal(existsSync(join(root, memoryRel("civi"))), false);
  assert.equal(isPractice(makeTempDir("mem-"), { env: { PLAYDREAMS_PRACTICE: "1" } }), true);
});

test("a long text becomes its first sentence plus the whole text", () => {
  const text = `Too much gold. ${"The shop looked cheap. ".repeat(30)}`;
  assert.equal(splitRule(text).rule, "Too much gold.");
  assert.ok(splitRule(text).reason.length > 600);
  assert.deepEqual(splitRule("Short."), { rule: "Short.", reason: "" });
});

test("the task is bounded words plus feature and platform; a listener has none", () => {
  const prompt = `ROLE: impl\nFEATURE: F-12\n${"alpha beta gamma delta ".repeat(500)} on Android`;
  const t = taskOf({ description: "Shop buttons", prompt });
  assert.ok(t.length <= TASK_WORDS);
  assert.equal(t[0], "feature:F-12");
  assert.ok(t.includes("shop") && t.includes("button") && t.includes("alpha"));
  assert.ok(taskOf({ prompt: "build it for android" }).includes("platform:android"));
  assert.deepEqual(taskOf({ prompt: "STUDIO-LISTENER\nwait for messages about the shop" }), []);
  for (const [a, b] of [
    ["placing", "placed"],
    ["buttons", "button"],
    ["entries", "entry"],
    ["dropping", "drop"],
    ["tiles", "tile"],
    ["boxes", "box"],
  ])
    assert.equal(stem(a), stem(b), a);
});

test("scope: feature and subject bring an entry in; not, engine and platform keep it out", () => {
  const item = (id, title, where = {}) => ({ id, title, where, proven: true });
  const items = [
    item("feature", "Pool the arrows.", { feature: "F-12" }),
    item("subject", "Never gold.", { for: ["shop"] }),
    item("not", "Shop price frames.", { for: ["shop"], not: ["win popup"] }),
    item("engine", "Shop scenes.", { for: ["shop"], engine: "unity" }),
    item("platform", "Shop buttons.", { for: ["shop"], platforms: ["ios"] }),
    item("general", "Keep names short."),
  ];
  const pick = (prompt) => {
    const r = selectMemory(items, taskOf({ prompt }), { engine: "godot" });
    return [r.matched.map((i) => i.id).sort(), r.general.map((i) => i.id)];
  };
  assert.deepEqual(pick("FEATURE: F-12\nfix it"), [["feature"], ["general"]]);
  assert.deepEqual(pick("shop card")[0], ["not", "platform", "subject"]);
  assert.deepEqual(pick("shop card shown in the win popup")[0], ["platform", "subject"]);
  assert.deepEqual(pick("shop card for android")[0], ["not", "subject"]);
  assert.deepEqual(pick("credits page")[0], []);
});

test("an archived section and an expired one are never delivered, only looked up", () => {
  const [row] = indexLog("civi", DESIGN_LOG, "## 1. Lives\n\nNo lives.\n", { archived: true });
  assert.equal(row.off, "archived");
  const root = makeTempDir("mem-");
  put(
    root,
    DESIGN_LOG,
    `# Log\n\n## 1. Event\n\n<!-- meta: expires=2026-10-01 -->\n\nDouble coins.\n`,
  );
  const off = (now) => logIndex(root, "civi", { now })[0].off ?? null;
  assert.equal(off("2026-09-30T00:00:00Z"), null);
  assert.equal(off("2026-10-01T00:00:00Z"), "expired", "the day it falls on, with the same index");
});

test("the log index is built once, refreshed when the log changes, and never writes the log", () => {
  const root = makeTempDir("mem-");
  const log =
    "# Log\n\n## 1. Lives\n\nNo lives.\n\n## Lesson — 2026-09-01 (L-1)\n\n> Unproven words.\n\nSource: lesson L-20260901-aaa, dispatch\n\n## 2. Lives\n\nLives in events.\n";
  put(root, DESIGN_LOG, log);
  const rows = logIndex(root, "civi");
  assert.deepEqual(
    rows.map((r) => [r.title, r.line, r.off ?? null, r.newer ?? false]),
    [
      ["1. Lives", 3, null, true],
      ["Lesson — 2026-09-01 (L-1)", 7, "old lesson", false],
      ["2. Lives", 13, null, false],
    ],
  );
  assert.equal(sectionText(root, rows[2]), "Lives in events.");
  const file = join(root, INDEX_DIR, "civi.json");
  const built = statSync(file).mtimeMs;
  logIndex(root, "civi");
  assert.equal(statSync(file).mtimeMs, built, "unchanged log: the index is reused");
  appendFileSync(join(root, DESIGN_LOG), "\n## 3. Coins\n\nCoins buy boosters.\n");
  const next = logIndex(root, "civi");
  assert.equal(next.length, 4);
  assert.equal(next[2].id, rows[2].id, "an unchanged section keeps its id");
  assert.ok(readFileSync(join(root, DESIGN_LOG), "utf8").startsWith(log));
});
