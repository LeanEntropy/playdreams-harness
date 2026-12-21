// What the index is FOR, and what must never leave it: redaction, needle recall across sessions,
// context rows, current-session exclusion, wrapper stripping, and the tokenizer. Scoping, session
// identity and replacement tracking are in transcript-search.test.mjs; the shared store fixtures in
// transcript-search.fixtures.test.mjs.
import assert from "node:assert/strict";
import { readFileSync, utimesSync } from "node:fs";
import { test } from "node:test";
import { SECRET_PATTERNS } from "./lib/redact-secrets.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { writeSessionRecord } from "./session-record.mjs";
import { indexPaths } from "./transcript-index.mjs";
import { build, entry, makeStore, rowsText } from "./transcript-search.fixtures.test.mjs";
import { currentSessionIds, main, searchIndex, tokenize } from "./transcript-search.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

// ── 4. redaction ─────────────────────────────────────────────────────────────────────────────
test("REDACTION: planted secrets reach neither the index files nor the output", async () => {
  const root = makeTempDir("ph-ts-secret-");
  const { store, write } = makeStore("ph-ts-secret-home-");
  const planted = [
    fake("sk-", "ant-api03-QQQQQQQQQQQQQQQQQQQQQQQQQQQQ"),
    fake("AKIA", "IOSFODNN7EXAMPLE"),
    fake("xoxb", "-9911223344-YYzzYYzzYYzz"),
    fake("ghp_", "TTTTTTTTTTTTTTTTTTTTTTTTTTTTTT"),
  ];
  write(root, "s-leak", [
    entry(root, "s-leak", `the anthropic key is ${planted[0]} for the deploy`),
    entry(root, "s-leak", `aws creds ${planted[1]} and slack ${planted[2]}`, "assistant"),
    entry(root, "s-leak", `TOKEN=${planted[3]}`),
  ]);
  await build(root, store);

  const files = [rowsText(root), readFileSync(indexPaths(root).manifest, "utf8")];
  for (const body of files)
    for (const secret of planted)
      assert.ok(!body.includes(secret), `${secret} landed in the index`);
  for (const body of files)
    for (const re of SECRET_PATTERNS) {
      re.lastIndex = 0;
      assert.ok(!re.test(body), `secret-shaped text survived: ${re}`);
    }

  const { hits } = await searchIndex("anthropic key deploy", { root });
  assert.ok(hits.length >= 1, "the surrounding prose is still searchable");
  for (const h of hits) for (const s of planted) assert.ok(!h.snippet.includes(s));
});

// ── 5. needle recall ─────────────────────────────────────────────────────────────────────────
test("RECALL: a once-mentioned identifier 40 messages deep is the top hit across 3 sessions", async () => {
  const root = makeTempDir("ph-ts-recall-");
  const { store, write } = makeStore("ph-ts-recall-home-");
  const filler = (i) => `routine step ${i}: ran the build, checked the log, moved on`;
  for (const s of ["s-1", "s-2", "s-3"]) {
    const rows = [];
    for (let i = 0; i < 60; i++) {
      if (s === "s-2" && i === 40)
        rows.push(entry(root, s, "the regression was in zorbulator_flush_v3 all along"));
      else if (s === "s-3" && i === 12)
        rows.push(entry(root, s, "the HUD lives at res://scenes/ui/hud_root.tscn now"));
      else rows.push(entry(root, s, filler(i), i % 2 ? "assistant" : "user"));
    }
    write(root, s, rows);
  }
  await build(root, store);

  const needle = await searchIndex("zorbulator_flush_v3", { root });
  assert.equal(needle.hits[0].sessionId, "s-2");
  assert.match(needle.hits[0].snippet, /zorbulator_flush_v3/);

  // The path query lands on the message holding it, whole path or split parts alike.
  for (const q of ["res://scenes/ui/hud_root.tscn", "hud_root tscn"]) {
    const r = await searchIndex(q, { root });
    assert.equal(r.hits[0].sessionId, "s-3", `query: ${q}`);
    assert.match(r.hits[0].snippet, /hud_root\.tscn/);
  }

  // Filters narrow the same corpus rather than re-ranking it.
  const userOnly = await searchIndex("routine step", { root, role: "user", limit: 5 });
  assert.ok(userOnly.hits.every((h) => h.role === "user"));
  const oneSession = await searchIndex("routine step", { root, session: "s-1", limit: 5 });
  assert.ok(oneSession.hits.every((h) => h.sessionId === "s-1"));
});

test("CONTEXT: --context returns the neighbouring rows of the same transcript", async () => {
  const root = makeTempDir("ph-ts-ctx-");
  const { store, write } = makeStore("ph-ts-ctx-home-");
  write(root, "s-ctx", [
    entry(root, "s-ctx", "before the interesting part"),
    entry(root, "s-ctx", "the fix was in kelvin_bridge_calibrate", "assistant"),
    entry(root, "s-ctx", "after the interesting part"),
  ]);
  await build(root, store);
  const { hits } = await searchIndex("kelvin_bridge_calibrate", { root, context: 1 });
  const texts = hits[0].context.map((c) => c.text);
  assert.deepEqual(texts, ["before the interesting part", "after the interesting part"]);
});

// ── 6. current-session exclusion ─────────────────────────────────────────────────────────────
test("CURRENT-SESSION: excluded by default, returned with --include-current", async () => {
  const root = makeTempDir("ph-ts-cur-");
  const { home, store, write } = makeStore("ph-ts-cur-home-");
  const older = write(root, "s-old", [entry(root, "s-old", "the pivot_damper_ratio was 0.4")]);
  write(root, "s-now", [entry(root, "s-now", "the pivot_damper_ratio is now 0.9")]);
  const past = new Date(Date.now() - 120_000);
  utimesSync(older, past, past);
  await build(root, store);

  const lines = [];
  const saved = { log: console.log, home: process.env.HOME, up: process.env.USERPROFILE };
  console.log = (...a) => lines.push(a.join(" "));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const savedSession = process.env.CLAUDE_SESSION_ID;
  delete process.env.CLAUDE_SESSION_ID;
  try {
    await main(["pivot_damper_ratio"], root);
    const excluded = lines.join("\n");
    // `session <id>` is the HIT line; the run also prints which source identified "now",
    // which names the excluded session on purpose.
    assert.ok(excluded.includes("session s-old"), "the past session is what search is for");
    assert.ok(!excluded.includes("session s-now"), "the live session is already in context");

    lines.length = 0;
    await main(["pivot_damper_ratio", "--include-current"], root);
    assert.ok(lines.join("\n").includes("s-now"), "--include-current overrides it");

    // Run from a WORKTREE while the live session's cwd is the parent root: the sanitized-dir
    // lookup matches nothing, so the newest indexed transcript is what identifies "now" — and
    // the caller is told that this answer is the GUESS, not an identification.
    process.env.HOME = makeTempDir("ph-ts-cur-nohome-");
    process.env.USERPROFILE = process.env.HOME;
    const guessed = currentSessionIds(root, { env: {} });
    assert.deepEqual(guessed.ids, ["s-now"]);
    assert.equal(guessed.source, "newest-mtime guess");
  } finally {
    if (savedSession === undefined) delete process.env.CLAUDE_SESSION_ID;
    else process.env.CLAUDE_SESSION_ID = savedSession;
    console.log = saved.log;
    if (saved.home === undefined) delete process.env.HOME;
    else process.env.HOME = saved.home;
    if (saved.up === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = saved.up;
  }
});

// ── 7. wrapper stripping carries through ─────────────────────────────────────────────────────
test("WRAPPERS: runtime-injected blocks are not indexed, the prose around them is", async () => {
  const root = makeTempDir("ph-ts-wrap-");
  const { store, write } = makeStore("ph-ts-wrap-home-");
  write(root, "s-wrap", [
    entry(
      root,
      "s-wrap",
      "please fix the loader\n<system-reminder>injected_reminder_marker text</system-reminder>",
    ),
    entry(root, "s-wrap", "meta expansion", "user", { isMeta: true }),
    entry(root, "s-wrap", "subagent chatter about hologram_shader", "assistant", {
      isSidechain: true,
    }),
  ]);
  await build(root, store);
  const body = rowsText(root);
  assert.ok(!body.includes("injected_reminder_marker"), "the wrapper's payload is not ours");
  assert.ok(!body.includes("hologram_shader"), "a sidechain is a different thread");
  assert.ok(!body.includes("meta expansion"), "a runtime-authored user entry is not the user");
  assert.equal((await searchIndex("loader", { root })).hits.length, 1);
});

// ── tokenizer ────────────────────────────────────────────────────────────────────────────────
test("TOKENIZER: identifiers survive whole and as parts", () => {
  const t = tokenize("res://scenes/ui/hud.tscn readTranscriptMessages boot_smoke_gate");
  for (const expected of [
    "res://scenes/ui/hud.tscn",
    "scenes",
    "hud",
    "tscn",
    "readtranscriptmessages",
    "transcript",
    "boot_smoke_gate",
    "smoke",
  ])
    assert.ok(t.includes(expected), `missing token: ${expected}`);
});

test("no index yet is a clear message, never a crash", async () => {
  const root = makeTempDir("ph-ts-empty-");
  const r = await searchIndex("anything", { root });
  assert.deepEqual(r.hits, []);
  assert.match(r.error, /--build/);
});

test("CURRENT-SESSION: identity beats the mtime guess, in a stated order", () => {
  // The mtime rule is a GUESS, and with two concurrent sessions it is inverted: the
  // older-but-still-live caller excluded the OTHER session and searched its own rows. Anything
  // that actually KNOWS the session id wins, and the source is reported so a wrong exclusion is
  // diagnosable rather than mysterious.
  const root = makeTempDir("ph-ts-ident-");
  const { write } = makeStore("ph-ts-ident-home-");
  write(root, "s-a", [entry(root, "s-a", "a fact about the flywheel_governor")]);

  // 4. nothing knows anything: the guess, named as one.
  assert.equal(currentSessionIds(root, { env: {} }).source, "newest-mtime guess");

  // 3. the SessionStart record the runtime's own session_id produced.
  writeSessionRecord(root, { sessionId: "s-recorded" });
  const recorded = currentSessionIds(root, { env: {} });
  assert.deepEqual(recorded.ids, ["s-recorded"]);
  assert.equal(recorded.source, "session record");

  // 2. the runtime states it in the environment.
  const fromEnv = currentSessionIds(root, { env: { CLAUDE_SESSION_ID: "s-env" } });
  assert.deepEqual(fromEnv.ids, ["s-env"]);
  assert.equal(fromEnv.source, "CLAUDE_SESSION_ID");

  // 1. the caller states it. Nothing beats being told.
  const told = currentSessionIds(root, {
    sessionId: "s-told",
    env: { CLAUDE_SESSION_ID: "s-env" },
  });
  assert.deepEqual(told.ids, ["s-told"]);
  assert.equal(told.source, "--session-id");
});

test("CURRENT-SESSION: --session-id excludes exactly that session", async () => {
  const root = makeTempDir("ph-ts-idflag-");
  const { store, write } = makeStore("ph-ts-idflag-home-");
  write(root, "s-mine", [entry(root, "s-mine", "the escapement_pallet is mine")]);
  write(root, "s-other", [entry(root, "s-other", "the escapement_pallet is theirs")]);
  await build(root, store);

  const lines = [];
  const savedLog = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await main(["escapement_pallet", "--session-id", "s-mine"], root);
  } finally {
    console.log = savedLog;
  }
  const out = lines.join("\n");
  assert.match(out, /current session via --session-id: s-mine/);
  assert.ok(out.includes("s-other"), "the OTHER session is what search is for");
  assert.ok(!out.includes("session s-mine"), "the named session is excluded");
});
