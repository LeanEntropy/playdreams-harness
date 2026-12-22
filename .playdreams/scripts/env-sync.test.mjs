import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkEnv,
  computeNewKeys,
  isBanner,
  parseDeclaredKeys,
  parseTemplateKeys,
  reconcileEnv,
  renderAppendBlock,
} from "./env-sync.mjs";

test("isBanner: dividers vs documentation", () => {
  assert.equal(isBanner("# #######################################"), true);
  assert.equal(isBanner("# --- Engine ---"), true);
  assert.equal(isBanner("#"), true);
  assert.equal(isBanner("# OpenAI key — enables the gpt-image-2."), false);
});

test("parseTemplateKeys: active + commented keys, optional flag, doc capture", () => {
  const tmpl = [
    "# --- Engine ---",
    "# #######################################",
    "",
    "# Path to the Godot 4.6 executable (only needed if `godot` isn't on PATH).",
    "# GODOT_BIN=C:/path/to/Godot.exe",
    "",
    "# Android SDK root (needed for Android exports).",
    "# ANDROID_SDK_ROOT=C:/path/to/Sdk",
    "# JDK for SIGNING the APK; unset = auto-detect Android Studio JBR.",
    "# JAVA_HOME=C:/jbr",
    "",
    "# OpenAI key — enables the gpt-image-2.",
    "OPENAI_API_KEY=",
  ].join("\n");
  const entries = parseTemplateKeys(tmpl);
  assert.deepEqual(
    entries.map((e) => e.key),
    ["GODOT_BIN", "ANDROID_SDK_ROOT", "JAVA_HOME", "OPENAI_API_KEY"],
  );

  const godot = entries.find((e) => e.key === "GODOT_BIN");
  assert.equal(godot.optional, true, "commented key is optional");
  assert.match(godot.comment, /Path to the Godot 4.6 executable/);
  assert.ok(!godot.comment.includes("---"), "section banner not captured as doc");

  const openai = entries.find((e) => e.key === "OPENAI_API_KEY");
  assert.equal(openai.optional, false, "active key is not optional");
  assert.equal(openai.comment, "# OpenAI key — enables the gpt-image-2.");

  // the "JDK ... unset = auto-detect" prose line must NOT become a key, and JAVA_HOME's doc
  // is that prose line (the line directly above it), captured as documentation
  assert.ok(!entries.some((e) => e.key === "JDK"), "prose containing '=' is not a key");
  const java = entries.find((e) => e.key === "JAVA_HOME");
  assert.match(java.comment, /JDK for SIGNING the APK/);
});

test("parseTemplateKeys: a commented prose line with spaced '=' is not a key", () => {
  const tmpl = "# default = auto-detect the fallback path\n# REAL_KEY=\n";
  const entries = parseTemplateKeys(tmpl);
  assert.deepEqual(
    entries.map((e) => e.key),
    ["REAL_KEY"],
  );
});

test("renderAppendBlock: header, commented vs active, doc carry-over", () => {
  const block = renderAppendBlock(
    [
      { key: "GEMINI_API_KEY", optional: false, comment: "# Google Gemini key." },
      { key: "JEN_COMFYUI_URL", optional: true, comment: "# Local ComfyUI URL." },
    ],
    { version: "1.50", date: "2026-06-23" },
  );
  assert.match(
    block,
    /# --- New in harness v1.50 \(2026-06-23\) — configure if you want these features ---/,
  );
  assert.match(block, /# Google Gemini key\.\nGEMINI_API_KEY=/); // active -> uncommented assignment
  assert.match(block, /# Local ComfyUI URL\.\n# JEN_COMFYUI_URL=/); // optional -> commented assignment
  assert.ok(block.startsWith("\n"), "leading blank line separates from prior .env content");
  assert.ok(block.endsWith("\n"), "trailing newline");
});

const E = (key, optional = true) => ({ key, optional, comment: "" });

test("computeNewKeys: excludes declared and seen, keeps genuinely new", () => {
  const templateKeys = [E("A"), E("B"), E("C"), E("D")];
  const fresh = computeNewKeys({
    templateKeys,
    declaredKeys: ["A"], // already in .env
    seen: ["B"], // already acknowledged
  });
  assert.deepEqual(
    fresh.map((e) => e.key),
    ["C", "D"],
  );
});

test("computeNewKeys: a key both seen and deleted from .env stays gone (no re-nag)", () => {
  const fresh = computeNewKeys({
    templateKeys: [E("DELETED_ON_PURPOSE")],
    declaredKeys: [], // user removed it from .env
    seen: ["DELETED_ON_PURPOSE"],
  });
  assert.deepEqual(fresh, []);
});

test("computeNewKeys: empty seen/declared -> everything is new", () => {
  const fresh = computeNewKeys({ templateKeys: [E("A"), E("B")] });
  assert.deepEqual(
    fresh.map((e) => e.key),
    ["A", "B"],
  );
});

test("parseDeclaredKeys: returns active assignment names, never values", () => {
  const env = [
    "# a comment",
    "OPENAI_API_KEY=sk-secret-value-123",
    "  GEMINI_API_KEY = another-secret ",
    "# COMMENTED_OUT=not-declared",
    "",
    "RUNCOMFY_TOKEN=",
  ].join("\n");
  const keys = parseDeclaredKeys(env);
  assert.deepEqual(keys, ["OPENAI_API_KEY", "GEMINI_API_KEY", "RUNCOMFY_TOKEN"]);
  // secret-safety: no value substring may appear anywhere in the output
  const blob = JSON.stringify(keys);
  for (const secret of ["sk-secret-value-123", "another-secret"]) {
    assert.ok(!blob.includes(secret), `value ${secret} leaked into output`);
  }
});

function mockFs(files) {
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error("ENOENT " + k);
    },
    existsSync: (p) => norm(p) in files,
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    mkdirSync: () => {},
  };
}

test("reconcileEnv: appends template keys new vs seen and missing from .env", () => {
  const fs = mockFs({
    "proj/.env.example": "# OpenAI.\nOPENAI_API_KEY=\n# Gemini.\nGEMINI_API_KEY=\n",
    "proj/.env": "OPENAI_API_KEY=sk-live-SECRET\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      envKeysSeen: ["OPENAI_API_KEY"],
    }),
  });
  const res = reconcileEnv({
    root: "proj",
    version: "1.50",
    fsLike: fs,
    now: new Date("2026-06-23T00:00:00Z"),
  });
  assert.deepEqual(res.appended, ["GEMINI_API_KEY"]);
  assert.deepEqual(res.seen.sort(), ["GEMINI_API_KEY", "OPENAI_API_KEY"]);
  const dotenv = fs._f["proj/.env"];
  assert.match(dotenv, /GEMINI_API_KEY=/);
  assert.ok(dotenv.includes("sk-live-SECRET"), "existing user value preserved untouched");
  assert.ok(
    res.appended.every((k) => !k.includes("SECRET")),
    "no value names leaked",
  );
});

test("reconcileEnv: idempotent — second run appends nothing", () => {
  const files = {
    "proj/.env.example": "# Gemini.\nGEMINI_API_KEY=\n",
    "proj/.env": "OPENAI_API_KEY=x\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: ["OPENAI_API_KEY"] }),
  };
  const fs = mockFs(files);
  const first = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs });
  assert.deepEqual(first.appended, ["GEMINI_API_KEY"]);
  // re-run WITHOUT persisting seen: the just-appended key is now an active .env declaration,
  // so declaredKeys alone must suppress a duplicate append
  const reRun = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs });
  assert.deepEqual(reRun.appended, [], "no duplicate append even before seen is persisted");
  // simulate caller persisting the new baseline before the next run
  files["proj/.playdreams/harness-version.json"] = JSON.stringify({ envKeysSeen: first.seen });
  const second = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs });
  assert.deepEqual(second.appended, []);
});

test("reconcileEnv: migration default — no recorded seen -> append nothing, seed baseline", () => {
  const fs = mockFs({
    "proj/.env.example": "# A.\nA=\n# B.\nB=\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ version: "1.40" }), // no envKeysSeen
  });
  const res = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs });
  assert.deepEqual(res.appended, [], "existing optional surface is NOT dumped on first run");
  assert.deepEqual(res.seen.sort(), ["A", "B"]);
});

test("reconcileEnv: dryRun computes but writes nothing", () => {
  const fs = mockFs({
    "proj/.env.example": "# B.\nB=\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: ["A"] }),
  });
  const before = fs._f["proj/.env"];
  const res = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs, dryRun: true });
  assert.deepEqual(res.appended, ["B"]);
  assert.equal(fs._f["proj/.env"], before, ".env unchanged on dry run");
});

test("reconcileEnv: no .env present -> no-op, seeds baseline", () => {
  const fs = mockFs({
    "proj/.env.example": "# A.\nA=\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: [] }),
  });
  const res = reconcileEnv({ root: "proj", version: "1.50", fsLike: fs });
  assert.deepEqual(res.appended, []);
  assert.deepEqual(res.seen, ["A"]);
});

test("checkEnv: reports new keys, writes nothing", () => {
  const files = {
    "proj/.env.example": "# A.\nA=\n# B.\nB=\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: ["A"] }),
  };
  const fs = mockFs(files);
  const snapshot = JSON.stringify(files);
  const res = checkEnv({ root: "proj", fsLike: fs });
  assert.deepEqual(res.newKeys, ["B"]);
  assert.equal(JSON.stringify(files), snapshot, "checkEnv must not write");
});

test("checkEnv: quiet when project never seeded (no envKeysSeen)", () => {
  const fs = mockFs({
    "proj/.env.example": "# A.\nA=\n# B.\nB=\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ version: "1.40" }),
  });
  assert.deepEqual(checkEnv({ root: "proj", fsLike: fs }).newKeys, []);
});

test("checkEnv: quiet when .env absent", () => {
  const fs = mockFs({
    "proj/.env.example": "# A.\nA=\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: [] }),
  });
  assert.deepEqual(checkEnv({ root: "proj", fsLike: fs }).newKeys, []);
});

test("corrupt non-array envKeysSeen is treated as never-seeded, not spread into chars", () => {
  // a garbled state file (string instead of array) must not explode into ['O','P','E',...]
  const files = {
    "proj/.env.example": "# A.\nA=\n# B.\nB=\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: "A" }),
  };
  const recon = reconcileEnv({ root: "proj", version: "1.50", fsLike: mockFs({ ...files }) });
  assert.deepEqual(recon.appended, [], "treated as unseeded -> migration default, append nothing");
  assert.deepEqual(
    recon.seen.sort(),
    ["A", "B"],
    "baseline reseeded to template names, not characters",
  );
  assert.deepEqual(
    checkEnv({ root: "proj", fsLike: mockFs({ ...files }) }).newKeys,
    [],
    "checkEnv stays quiet",
  );
});

// ── A ZERO-CONFIGURATION PROJECT REPORTED ITSELF FULLY IN SYNC ────────────────
// `{newKeys: []}` was the answer both for "every template key is declared" and for "there is
// nothing here to compare", so a project missing the very files this reconciles printed
// "in sync" and exited 0. These fail against the version whose guard was `return { newKeys: [] }`.

const VER = "proj/.playdreams/harness-version.json";
const TPL = "proj/.env.example";
const CFG = "proj/" + ".env";

test("NOTHING TO COMPARE is not 'in sync' — the absent inputs are named", () => {
  const r = checkEnv({ root: "proj", fsLike: mockFs({}) });
  assert.deepEqual(r.newKeys, [], "the session banner's contract is unchanged");
  assert.equal(r.comparable, false, "but the CLI can now tell the two empty states apart");
  assert.match(r.reason, /nothing to compare/);
  assert.match(r.reason, /never reconciled is not an .env that is in sync/);
});

test("NO BASELINE PERSISTED is its own unverifiable state, not a clean sweep", () => {
  const r = checkEnv({
    root: "proj",
    fsLike: mockFs({ [TPL]: "A=\nB=\n", [CFG]: "A=1\nB=2\n" }),
  });
  assert.equal(r.comparable, false);
  assert.match(r.reason, /harness-version\.json/);
});

test("a real comparison reports its DENOMINATOR — the template key count", () => {
  const r = checkEnv({
    root: "proj",
    fsLike: mockFs({
      [TPL]: "A=\nB=\nC=\n",
      [CFG]: "A=1\nB=2\nC=3\n",
      [VER]: JSON.stringify({ envKeysSeen: ["A", "B", "C"] }),
    }),
  });
  assert.equal(r.comparable, true);
  assert.deepEqual(r.newKeys, []);
  assert.equal(r.of, 3, "3 of 3 reconciled — the number the verdict rests on");
});

test("a genuinely drifted config still reports its new keys, and its denominator", () => {
  const r = checkEnv({
    root: "proj",
    fsLike: mockFs({
      [TPL]: "A=\nB=\nC=\n",
      [CFG]: "A=1\n",
      [VER]: JSON.stringify({ envKeysSeen: ["A"] }),
    }),
  });
  assert.equal(r.comparable, true);
  assert.deepEqual(r.newKeys, ["B", "C"]);
  assert.equal(r.of, 3);
});

test("reconcileEnv skips PUBLISHER-class keys when the project declares a publisher file; unchanged otherwise", async () => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const run = (envText) => {
    const root = makeTempDir("env-sync-pub-");
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".env.example"), "GODOT_BIN=\nOPENAI_API_KEY=\n");
    writeFileSync(
      join(root, ".playdreams", "harness-version.json"),
      JSON.stringify({ envKeysSeen: [] }),
    );
    writeFileSync(join(root, ".env"), envText);
    return reconcileEnv({ root }).appended;
  };
  assert.deepEqual(run("PUBLISHER_ENV_FILE=/srv/s/.env.publisher\n"), ["GODOT_BIN"]);
  assert.deepEqual(run("X=1\n"), ["GODOT_BIN", "OPENAI_API_KEY"]);
});
test("lesson sharing paused: the lessons switch is never seeded into .env nor reported missing", () => {
  const files = () => ({
    "proj/.env.example":
      "# Lessons.\n# PLAYDREAMS_SHARE_LESSONS=on\n# Insights.\n# PLAYDREAMS_REPORT_INSIGHTS=on\n",
    "proj/.env": "A=1\n",
    "proj/.playdreams/harness-version.json": JSON.stringify({ envKeysSeen: ["A"] }),
  });
  const fs = mockFs(files());
  assert.deepEqual(reconcileEnv({ root: "proj", fsLike: fs }).appended, [
    "PLAYDREAMS_REPORT_INSIGHTS",
  ]);
  assert.doesNotMatch(fs._f["proj/.env"], /PLAYDREAMS_SHARE_LESSONS/);
  assert.deepEqual(checkEnv({ root: "proj", fsLike: mockFs(files()), osEnv: {} }).newKeys, [
    "PLAYDREAMS_REPORT_INSIGHTS",
  ]);
});
