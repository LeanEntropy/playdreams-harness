import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkVerdict, emitPopupSkin, run } from "./emit-popup-skin.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// A trimmed-but-valid popup-skin contract (real shape: slots with a proc fallback fill).
const CONTRACT = {
  schema: "playdreams.popup-skin.contract.v2",
  slots: {
    popup_frame: { proc: { fill: "#f6f3eb", border: "#caa873", borderW: 4, radius: 28 } },
    header_bar: { proc: { fill: "#7d481e", border: "#ffdf7a", borderW: 3, radius: 20 } },
    primary_pill: { proc: { fill: "#3fa94e", border: "#ffdf7a", borderW: 3, radius: 40 } },
  },
};

// A minimal palette-only skin spec (renders via the procedural fallback tier).
const SPEC = {
  schema: "playdreams.popup-skin.spec.v1",
  id: "brown",
  title: "Brown",
  palette: { title_color: "#3a2415", body_text_color: "#3a2415" },
  slots: {
    popup_frame: {
      surface: "#f4f6f8",
      border: "#1c2733",
      borderW: [4, 4, 4, 4],
      radius: [28, 28, 28, 28],
    },
    header_bar: { surface: "#3f5a73", borderW: [0, 0, 0, 4], radius: [24, 24, 0, 0] },
    primary_pill: {
      surface: "#3f9e6a",
      border: "#1c2733",
      borderW: [5, 5, 5, 5],
      radius: [50, 50, 50, 50],
    },
  },
};

// Lay down a fake harness project rooted at `root`, with the kit contract + one skin spec under
// `<gameRoot>/ui/...`, where gameRoot = join(root, gameDir). Writes config.json so the emitter's
// game-dir resolver (game-dir.mjs) finds gameDir exactly as the real harness does.
function scaffold(root, gameDir) {
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ gameDir }));
  const gameRoot = join(root, gameDir);
  mkdirSync(join(gameRoot, "ui", "popup_kit"), { recursive: true });
  writeFileSync(
    join(gameRoot, "ui", "popup_kit", "popup-skin.contract.json"),
    JSON.stringify(CONTRACT),
  );
  mkdirSync(join(gameRoot, "ui", "skins", "brown"), { recursive: true });
  writeFileSync(join(gameRoot, "ui", "skins", "brown", "skin.spec.json"), JSON.stringify(SPEC));
  return gameRoot;
}

// gameDir="." (existing-game onboarding: the game IS the repo root). This is the case the hardcoded
// "Game/" prefix broke — the emitter must resolve the game root, not assume "Game/".
test('run() resolves gameDir="." and emits skin.tres at the repo root', () => {
  const root = makeTempDir("emitskin-dot-");
  try {
    const gameRoot = scaffold(root, ".");
    const res = run({ root, skin: "brown", quiet: true });
    assert.equal(res.wrote, 1);
    const outPath = join(gameRoot, "ui", "skins", "brown", "skin.tres");
    assert.ok(existsSync(outPath), `expected emitted .tres at ${outPath}`);
    const text = readFileSync(outPath, "utf8");
    assert.match(text, /script_class="PopupSkin"/);
    assert.match(text, /id = &"brown"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// gameDir="Game" (the /new-game default). Guards against regressing the currently-working path.
test('run() resolves gameDir="Game" and emits skin.tres under <root>/Game', () => {
  const root = makeTempDir("emitskin-game-");
  try {
    const gameRoot = scaffold(root, "Game");
    const res = run({ root, skin: "brown", quiet: true });
    assert.equal(res.wrote, 1);
    const outPath = join(gameRoot, "ui", "skins", "brown", "skin.tres");
    assert.ok(existsSync(outPath), `expected emitted .tres at ${outPath}`);
    const text = readFileSync(outPath, "utf8");
    assert.match(text, /script_class="PopupSkin"/);
    assert.match(text, /id = &"brown"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── `--all --check` ON A PROJECT WITH NO SKINS ────────────────────────────────
// Zero registered skins meant zero loop iterations, `changed === 0`, exit 0 — a CI check reading
// as "every skin verified current" on a project that has no skins. These fail against the version
// whose whole verdict was `if (check && changed) process.exitCode = 1`.

test("NO REGISTERED SKINS is unverifiable, not 'every skin is up to date'", () => {
  const v = checkVerdict({ ids: [], results: [], changed: 0, all: true });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /compared nothing/);
});

test("every registered skin missing its spec is unverifiable, and names the population", () => {
  const v = checkVerdict({ ids: ["brown", "green"], results: [], changed: 0, all: true });
  assert.equal(v.status, "unverifiable");
  assert.equal(
    v.of,
    2,
    "the registry named two — that is the denominator the silence hides behind",
  );
});

test("a real check passes with `N of M skin(s) compared`", () => {
  const v = checkVerdict({
    ids: ["brown", "green"],
    results: [
      { id: "brown", isSame: true },
      { id: "green", isSame: true },
    ],
    changed: 0,
  });
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 2);
  assert.equal(v.of, 2);
});

test("a SKIPPED registry entry stays skipped, but shows up in the denominator", () => {
  const v = checkVerdict({
    ids: ["brown", "green"],
    results: [{ id: "brown", isSame: true }],
    changed: 0,
    all: true,
  });
  assert.equal(v.status, "pass", "one real comparison is a real pass — the skip is not a failure");
  assert.equal(v.checked, 1);
  assert.equal(v.of, 2);
  assert.match(v.detail, /1 registered skin\(s\) have no skin\.spec\.json/);
});

test("an out-of-date skin fails and names it", () => {
  const v = checkVerdict({
    ids: ["brown"],
    results: [{ id: "brown", isSame: false }],
    changed: 1,
  });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /out of date: brown/);
});

// ── B14: generalised emitter (I272, I273, I298, I302) ─────────────────────────

test("--check reads a CRLF copy of the emitted .tres as current", () => {
  const root = makeTempDir("emitskin-crlf-");
  try {
    const gameRoot = scaffold(root, "Game");
    run({ root, skin: "brown", quiet: true });
    const outPath = join(gameRoot, "ui", "skins", "brown", "skin.tres");
    writeFileSync(outPath, readFileSync(outPath, "utf8").replace(/\n/g, "\r\n"));
    const res = run({ root, skin: "brown", check: true, quiet: true });
    process.exitCode = 0;
    assert.equal(res.changed, 0, "a git autocrlf checkout must not read as out of date");
    assert.equal(res.verdict.status, "pass");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second skin with its own token file resolves against THAT file", () => {
  const root = makeTempDir("emitskin-tokens-");
  try {
    const gameRoot = scaffold(root, "Game");
    mkdirSync(join(root, "docs", "ui"), { recursive: true });
    writeFileSync(join(root, "docs", "ui", "tokens.json"), '{"palette":{"ink":"#ff0000"}}');
    writeFileSync(join(root, "docs", "ui", "green-tokens.json"), '{"palette":{"ink":"#00ff00"}}');
    const skinDir = (id) => join(gameRoot, "ui", "skins", id);
    const brown = { ...SPEC, palette: { title_color: "$ink" } };
    writeFileSync(join(skinDir("brown"), "skin.spec.json"), JSON.stringify(brown));
    mkdirSync(skinDir("green"), { recursive: true });
    const green = {
      ...SPEC,
      id: "green",
      tokens: "docs/ui/green-tokens.json",
      palette: { title_color: "$ink" },
    };
    writeFileSync(join(skinDir("green"), "skin.spec.json"), JSON.stringify(green));
    run({ root, skin: "brown", quiet: true });
    run({ root, skin: "green", quiet: true });
    const read = (id) => readFileSync(join(skinDir(id), "skin.tres"), "utf8");
    assert.match(read("brown"), /title_color = Color\(1, 0, 0, 1\)/);
    assert.match(read("green"), /title_color = Color\(0, 1, 0, 1\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unknown slot errors and lists the contract's slots", () => {
  const spec = { ...SPEC, slots: { ...SPEC.slots, mystery_bar: { surface: "#ffffff" } } };
  assert.throws(
    () => emitPopupSkin(spec, CONTRACT),
    (e) =>
      /unknown slot "mystery_bar"/.test(e.message) &&
      /popup_frame, header_bar, primary_pill/.test(e.message),
  );
  const tex = { ...SPEC, textures: { mystery_bar: "res://x.png" } };
  assert.throws(() => emitPopupSkin(tex, CONTRACT), /unknown slot "mystery_bar".*popup_frame/);
});

test("texture slots, palette keys and fonts come from the contract, not a hard-coded list", () => {
  const contract = {
    ...CONTRACT,
    slots: { ...CONTRACT.slots, ribbon: { proc: { fill: "#ffffff" } } },
    skinFields: {
      palette: { title_color: "#000000", glow_color: "#ffffff" },
      fonts: { display: "display_font", numeric: "numeric_font" },
    },
  };
  const spec = {
    ...SPEC,
    palette: { glow_color: "#00ff00" },
    textures: { ribbon: "res://ribbon.png" },
    fonts: { numeric: "res://num.ttf" },
  };
  const { text, warnings } = emitPopupSkin(spec, contract);
  assert.match(text, /ribbon = ExtResource\(/);
  assert.match(text, /glow_color = Color\(0, 1, 0, 1\)/);
  assert.match(text, /numeric_font = ExtResource\(/);
  assert.doesNotMatch(text, /scrim_color/, "palette keys follow the contract's list");
  assert.deepEqual(warnings, []);
  const badFont = { ...SPEC, fonts: { bogus: "res://b.ttf" } };
  assert.throws(
    () => emitPopupSkin(badFont, contract),
    /unknown font role "bogus".*display, numeric/,
  );
});

const KIT = join(import.meta.dirname, "..", "code-templates", "popup_kit");

test("shipped contract: every h-pill is a true 9-slice that fits its base art", () => {
  const c = JSON.parse(readFileSync(join(KIT, "popup-skin.contract.json"), "utf8"));
  const pills = Object.entries(c.slots).filter(([, s]) => s.kind === "h-pill");
  assert.ok(pills.length > 0);
  for (const [id, s] of pills) {
    const [l, t, r, b] = s.margins;
    assert.ok(t > 0 && b > 0, `${id}: top/bottom margins must be non-zero (9-slice, not 3-slice)`);
    assert.ok(l + r < s.base[0] && t + b < s.base[1], `${id}: margins must leave a centre`);
  }
  assert.ok(c.skinFields?.palette && c.skinFields?.fonts, "contract declares skinFields");
});

test("validator checks the skin's DRAWN margins, not only the contract defaults", () => {
  const src = readFileSync(join(KIT, "validators", "popup_skin_validator.gd"), "utf8");
  assert.match(src, /skin\.margins\.get\(/, "validator must read the skin's per-slot margins");
});
