// @policy-test
// Every settings seed the harness ships (root = Godot/Unity, the web track, the art profile) wires the
// Art Studio wake: studio-rewake on Stop and on a SessionStart matcher covering clear and resume, each
// asyncRewake with the 43260 s timeout, and the studio-session SessionStart hook (startup, clear,
// resume, compact; synchronous). A merge against each seed (authoritative or not) keeps them. A seed
// that drops them leaves its sessions with no wake path ("Jen is away").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mergeHookEntries } from "./settings-hooks-merge.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SEEDS = [
  ".claude/settings.json",
  ".playdreams/engines/web/settings.json",
  ".playdreams/profiles/art/settings.json",
];
const read = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
const entriesFor = (seed, event, file) =>
  (seed.hooks?.[event] ?? []).flatMap((g) =>
    (g.hooks ?? [])
      .filter((e) => String(e.command ?? "").includes(`/.playdreams/hooks/${file}`))
      .map((e) => ({ matcher: g.matcher ?? "", e })),
  );

for (const rel of SEEDS) {
  test(`${rel}: studio-rewake on Stop and SessionStart clear|resume, async, 43260`, () => {
    const seed = read(rel);
    const stop = entriesFor(seed, "Stop", "studio-rewake.mjs");
    const start = entriesFor(seed, "SessionStart", "studio-rewake.mjs");
    assert.equal(stop.length, 1, "one Stop registration");
    assert.ok(start.length >= 1, "a SessionStart registration");
    for (const { e } of [...stop, ...start]) {
      assert.equal(e.asyncRewake, true);
      assert.equal(e.timeout, 43260);
    }
    const m = start.map((s) => s.matcher.split("|"));
    assert.ok(
      m.some((x) => x.includes("clear") && x.includes("resume")),
      JSON.stringify(m),
    );
  });

  test(`${rel}: studio-session on SessionStart startup|clear|resume|compact, synchronous`, () => {
    const seed = read(rel);
    const hits = entriesFor(seed, "SessionStart", "studio-session.mjs");
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0].matcher.split("|").sort(), ["clear", "compact", "resume", "startup"]);
    assert.notEqual(hits[0].e.async, true);
    assert.notEqual(hits[0].e.asyncRewake, true);
  });

  test(`${rel}: a merge against the seed keeps the wake wiring (authoritative too)`, () => {
    const seed = read(rel);
    for (const authoritative of [false, true]) {
      const target = { hooks: {} };
      const res = mergeHookEntries({
        target,
        stock: seed,
        shippedHooks: ["studio-rewake.mjs", "studio-session.mjs"],
        authoritative,
      });
      assert.ok(!res.error);
      assert.equal(entriesFor(target, "Stop", "studio-rewake.mjs").length, 1);
      assert.ok(entriesFor(target, "SessionStart", "studio-rewake.mjs").length >= 1);
      assert.equal(entriesFor(target, "SessionStart", "studio-session.mjs").length, 1);
    }
  });
}
