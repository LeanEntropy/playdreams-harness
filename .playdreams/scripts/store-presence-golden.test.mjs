// Golden acceptance fixture for Dani's store-presence pipeline (P1). It drives the REAL CLIs
// (marketing-shots.mjs, store-deploy.mjs) over a real mkdtemp tree, against the REAL shipped store
// specs (loaded at runtime — never hardcoded dims/limits), with REAL decodable PNGs (full png-codec
// encodes). No mocked runners: every deterministic contract the acceptance test flows through — shot
// plan → dims → normalize → placement → store validate → bundle — runs for real, on real files, with
// real exit codes. The ONLY fabricated inputs are the pixels Godot/GenAI would produce (CI has no Godot
// and no API key), written as real on-disk PNGs at the real dims; that real-render leg is the
// example-game first-run checklist, not this test. Zero credentials anywhere. Plan rev 3, Step 11.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { resolveSlotDims } from "./marketing-shots.mjs";
import { classifyPath, ownershipDecision } from "./ownership.mjs";
import { DANI_DIR, SCOPE_STATE, SHOT_LIST } from "./paths.mjs";
import { encodePng } from "./png-codec.mjs";
import { initState, saveState, setTargets } from "./scope-state.mjs";
import { loadSpec, pngInfo } from "./store-spec.mjs";
import { APP_LEVEL_FILES } from "./store-spec-apple.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

// Run a harness CLI for real; capture its exit code + parsed JSON stdout (the CLIs JSON-print then
// exit(code), so a non-zero exit throws and carries stdout on the error). Windows-safe: node argv,
// never a shell-interpolated path.
function runNode(script, cliArgs, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [join(SCRIPTS_DIR, script), ...cliArgs], {
      windowsHide: true,
      cwd,
      encoding: "utf8",
    });
    return { code: 0, stdout, json: safeJson(stdout) };
  } catch (e) {
    const stdout = String(e.stdout ?? "");
    return { code: e.status ?? 1, stdout, json: safeJson(stdout) };
  }
}
function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// A real, decodable PNG at exact dims. colorType 6 = RGBA (Godot's output / GenAI masters); 2 = no-alpha.
// Solid opaque fill: the store checks are size/aspect/alpha/count, not variance, so a solid frame is a
// faithful stand-in and keeps deflate cheap.
function fabricatePng(width, height, colorType, rgb = [64, 120, 200]) {
  const [r, g, b] = rgb;
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  }
  return encodePng({ width, height, data, colorType });
}

const fit = (s, max) => (max && [...s].length > max ? [...s].slice(0, max).join("") : s);

function listFilesRecursive(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFilesRecursive(p));
    else out.push(p);
  }
  return out;
}

// Hand-seed a store-valid Play listing (correct PNGs placed directly) — the baseline the negative
// controls each break in exactly one place, proving the validating tool is load-bearing.
function seedGreenPlay(root) {
  const play = loadSpec("play");
  const loc = join(root, "fastlane", "metadata", "android", "en-US");
  const img = join(loc, "images");
  mkdirSync(join(img, "phoneScreenshots"), { recursive: true });
  const lim = (k) => play.fields.find((f) => f.key === k).maxChars;
  writeFileSync(join(loc, "title.txt"), fit("Example Puzzle", lim("title")));
  writeFileSync(join(loc, "short_description.txt"), "A calming tile-matching game.");
  writeFileSync(join(loc, "full_description.txt"), "Match tiles, clear the board, and unwind.");
  writeFileSync(join(img, "icon.png"), fabricatePng(512, 512, 6)); // alpha OK for the Play icon
  writeFileSync(join(img, "featureGraphic.png"), fabricatePng(1024, 500, 2)); // no alpha
  writeFileSync(join(img, "phoneScreenshots", "1.png"), fabricatePng(1080, 2160, 2));
  writeFileSync(join(img, "phoneScreenshots", "2.png"), fabricatePng(1080, 2160, 2));
  return { loc, img };
}

test("golden: Godot-shaped project → Play + Apple store presence, end to end", () => {
  const play = loadSpec("play");
  const apple = loadSpec("apple");
  const lim = (spec, k) => spec.fields.find((f) => f.key === k).maxChars;
  const tmp = makeTempDir("store-presence-golden-");
  try {
    // 1. Seed a Godot-shaped project via the REAL modules ------------------------------------------
    mkdirSync(join(tmp, ".playdreams"), { recursive: true });
    writeFileSync(
      join(tmp, ".playdreams", "config.json"),
      JSON.stringify({ gameDir: "Game", engine: "godot" }, null, 2) + "\n",
    );
    let state = initState({ name: "Example Puzzle", lane: "production" });
    state = setTargets(state, ["android", "ios"]);
    saveState(state, join(tmp, SCOPE_STATE));
    mkdirSync(join(tmp, "docs"), { recursive: true });
    writeFileSync(
      join(tmp, "docs", "GDD.md"),
      "# Example Puzzle\n\nA calming tile-matching game.\n",
    );
    mkdirSync(dirname(join(tmp, SHOT_LIST)), { recursive: true });
    writeFileSync(
      join(tmp, SHOT_LIST),
      JSON.stringify(
        {
          locale: "en-US",
          shots: [
            {
              id: "board",
              scene: "res://Game/scenes/main.tscn",
              label: "The board",
              afterFrames: 30,
            },
            {
              id: "clear",
              scene: "res://Game/scenes/main.tscn",
              label: "A clear",
              afterFrames: 60,
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );

    // The shot list resolves against the Play spec (proves it is consumed, not just present).
    const plan = runNode("marketing-shots.mjs", ["plan", "--store", "play", "--project", tmp], tmp);
    assert.equal(plan.code, 0, plan.stdout);
    const phoneSlot = plan.json.slots.find((s) => s.key === "phoneScreenshots");
    assert.ok(
      phoneSlot && phoneSlot.shots.length === 2,
      "plan resolves phoneScreenshots from the shot list",
    );

    // 2. Text lands — sized against the LOADED spec's char limits ----------------------------------
    const playLoc = join(tmp, "fastlane", "metadata", "android", "en-US");
    mkdirSync(playLoc, { recursive: true });
    writeFileSync(join(playLoc, "title.txt"), fit("Example Puzzle", lim(play, "title")));
    writeFileSync(
      join(playLoc, "short_description.txt"),
      fit("A calming tile-matching game.", lim(play, "shortDescription")),
    );
    writeFileSync(
      join(playLoc, "full_description.txt"),
      fit(
        "Match tiles, clear the board, and unwind — a relaxing solitaire mahjong.",
        lim(play, "fullDescription"),
      ),
    );
    const appleLoc = join(tmp, "fastlane", "metadata", "en-US");
    mkdirSync(appleLoc, { recursive: true });
    writeFileSync(join(appleLoc, "name.txt"), fit("Example Puzzle", lim(apple, "name")));
    writeFileSync(
      join(appleLoc, "description.txt"),
      fit(
        "Match tiles, clear the board, and unwind with this relaxing solitaire mahjong.",
        lim(apple, "description"),
      ),
    );
    writeFileSync(join(appleLoc, "support_url.txt"), "https://example-game.example/support");
    writeFileSync(join(appleLoc, "privacy_url.txt"), "https://example-game.example/privacy"); // required on `new`
    // Apple's app-level files live at the metadata ROOT; validate blocks without them (appLevel).
    const appleRoot = join(tmp, "fastlane", "metadata");
    mkdirSync(join(appleRoot, "review_information"), { recursive: true });
    for (const f of APP_LEVEL_FILES) writeFileSync(join(appleRoot, f), "x\n");

    // Text present but no images yet: text items green, the ONLY blockers are image slots.
    const vText = runNode(
      "store-deploy.mjs",
      ["validate", "--store", "play", "--release", "new", "--project", tmp],
      tmp,
    );
    assert.equal(vText.code, 1, "text-only Play validate is blocked (no images yet)");
    for (const k of ["title", "shortDescription", "fullDescription"])
      assert.equal(vText.json.items.find((i) => i.key === k).status, "ok", `${k} text is green`);
    assert.ok(vText.json.summary.blocked.length > 0, "some image slot blocks");
    for (const k of vText.json.summary.blocked)
      assert.ok(
        ["icon", "featureGraphic", "phoneScreenshots"].includes(k),
        `blocked only on image slot, got ${k}`,
      );

    // 3. "Renders" land — fabricate what capture+GenAI produce, then run the REAL derive + place -----
    const sdims = resolveSlotDims(play, "phoneScreenshots", {}); // spec default (1080x2160)
    const stagePhone = join(tmp, DANI_DIR, "shots", "play", "phoneScreenshots");
    mkdirSync(stagePhone, { recursive: true });
    writeFileSync(join(stagePhone, "01-board.png"), fabricatePng(sdims.width, sdims.height, 6)); // Godot RGBA
    writeFileSync(join(stagePhone, "02-clear.png"), fabricatePng(sdims.width, sdims.height, 6));
    const iconDim = resolveSlotDims(play, "icon", {}).width; // 512
    mkdirSync(join(tmp, "art", "marketing"), { recursive: true });
    writeFileSync(
      join(tmp, "art", "marketing", "icon-master.png"),
      fabricatePng(iconDim * 2, iconDim * 2, 6),
    );
    writeFileSync(
      join(tmp, "art", "marketing", "feature-graphic-master.png"),
      fabricatePng(1536, 1024, 6),
    );

    const derive = runNode(
      "marketing-shots.mjs",
      [
        "derive",
        "--store",
        "play",
        "--icon",
        "art/marketing/icon-master.png",
        "--feature-graphic",
        "art/marketing/feature-graphic-master.png",
        "--project",
        tmp,
      ],
      tmp,
    );
    assert.equal(derive.code, 0, derive.stdout);
    const placePlay = runNode(
      "marketing-shots.mjs",
      ["place", "--store", "play", "--project", tmp],
      tmp,
    );
    assert.equal(placePlay.code, 0, placePlay.stdout);

    const playImg = join(playLoc, "images");
    const icon = pngInfo(readFileSync(join(playImg, "icon.png")));
    assert.deepEqual([icon.width, icon.height], [512, 512], "icon 512x512");
    const fg = pngInfo(readFileSync(join(playImg, "featureGraphic.png")));
    assert.deepEqual([fg.width, fg.height], [1024, 500], "featureGraphic 1024x500");
    assert.equal(fg.alpha, false, "featureGraphic no alpha");
    const phone = readdirSync(join(playImg, "phoneScreenshots")).filter((f) => f.endsWith(".png"));
    assert.ok(phone.length >= 2, "phoneScreenshots >= 2");
    for (const f of phone)
      assert.equal(
        pngInfo(readFileSync(join(playImg, "phoneScreenshots", f))).alpha,
        false,
        `${f} no alpha`,
      );

    // 4. Play validates green + bundles ready ------------------------------------------------------
    const vPlay = runNode(
      "store-deploy.mjs",
      ["validate", "--store", "play", "--release", "new", "--project", tmp],
      tmp,
    );
    assert.equal(vPlay.code, 0, "Play validate green: " + vPlay.stdout);

    const bundle = runNode(
      "store-deploy.mjs",
      ["bundle", "--store", "play", "--release", "new", "--project", tmp],
      tmp,
    );
    assert.equal(bundle.code, 0, bundle.stdout);
    const bdir = join(tmp, "store-bundle", "play-new");
    for (const f of ["CHECKLIST.md", "COPY-PASTE.md", "bundle-report.json"])
      assert.ok(existsSync(join(bdir, f)), `bundle has ${f}`);
    const report = JSON.parse(readFileSync(join(bdir, "bundle-report.json"), "utf8"));
    assert.equal(report.ready, true, "bundle report ready");
    assert.ok(
      existsSync(join(bdir, "images", "icon", "icon.png")),
      "icon copied under images/<slot>/",
    );
    assert.ok(existsSync(join(bdir, "images", "featureGraphic", "featureGraphic.png")));
    assert.ok(
      readdirSync(join(bdir, "images", "phoneScreenshots")).some((f) => f.endsWith(".png")),
    );

    // 5. Apple validates green — fabricate iphone69 + ipad13 via the same place path ----------------
    for (const cls of ["iphone69", "ipad13"]) {
      const d = resolveSlotDims(apple, cls, {}); // spec captureSize — breaks (correctly) if the spec changes
      const stage = join(tmp, DANI_DIR, "shots", "apple", cls);
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, "01.png"), fabricatePng(d.width, d.height, 6));
    }
    const placeApple = runNode(
      "marketing-shots.mjs",
      ["place", "--store", "apple", "--project", tmp],
      tmp,
    );
    assert.equal(placeApple.code, 0, placeApple.stdout);
    const vApple = runNode(
      "store-deploy.mjs",
      ["validate", "--store", "apple", "--release", "new", "--project", tmp],
      tmp,
    );
    assert.equal(vApple.code, 0, "Apple validate green: " + vApple.stdout);

    // 8. Zero credentials anywhere in the produced tree --------------------------------------------
    const credRe =
      /(^\.env$|\.env\.|service-account.*\.json$|\.p8$|\.p12$|\.pem$|\.jks$|\.keystore$)/i;
    for (const f of listFilesRecursive(tmp))
      assert.ok(!credRe.test(basename(f)), `no credential file in the tree: ${f}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// 6. Negative controls — each breaks the green baseline in exactly one place; a weakened tool goes red.
test("negative controls: the store tools are load-bearing (red if weakened)", () => {
  const tmp = makeTempDir("store-presence-neg-");
  try {
    // (a) an RGBA feature graphic placed RAW (bypassing normalize) → validate blocks, naming alpha.
    const a = join(tmp, "raw-alpha");
    const { img } = seedGreenPlay(a);
    writeFileSync(join(img, "featureGraphic.png"), fabricatePng(1024, 500, 6)); // colorType 6 = has alpha
    const vA = runNode(
      "store-deploy.mjs",
      ["validate", "--store", "play", "--release", "new", "--project", a],
      a,
    );
    assert.equal(vA.code, 1, "raw-alpha feature graphic blocks validate");
    const fgItem = vA.json.items.find((i) => i.key === "featureGraphic");
    assert.equal(fgItem.status, "fail");
    assert.match(fgItem.detail, /alpha/i, "the failure names the alpha problem");

    // (b) a 1080x2400 screenshot (aspect 2.22 > 2.0) → marketing-shots check fails on aspect.
    const b = join(tmp, "bad-aspect");
    const stage = join(b, DANI_DIR, "shots", "play", "phoneScreenshots");
    mkdirSync(stage, { recursive: true });
    writeFileSync(join(stage, "01.png"), fabricatePng(1080, 2400, 6));
    writeFileSync(join(stage, "02.png"), fabricatePng(1080, 2400, 6));
    const chk = runNode("marketing-shots.mjs", ["check", "--store", "play", "--project", b], b);
    assert.equal(chk.code, 1, "over-aspect screenshots fail check");
    assert.ok(
      chk.json.problems.some((p) => /aspect/i.test(p)),
      "the failure names the aspect problem",
    );

    // (c) an over-limit Play title → validate blocks on the title.
    const c = join(tmp, "over-title");
    const { loc } = seedGreenPlay(c);
    const titleMax = loadSpec("play").fields.find((f) => f.key === "title").maxChars;
    writeFileSync(join(loc, "title.txt"), "x".repeat(titleMax + 15));
    const vC = runNode(
      "store-deploy.mjs",
      ["validate", "--store", "play", "--release", "new", "--project", c],
      c,
    );
    assert.equal(vC.code, 1, "over-limit title blocks validate");
    assert.ok(vC.json.summary.blocked.includes("title"), "title is the blocker");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// 7. Ownership — the Dani partition holds (pure classifier, no fs).
test("ownership classification holds for the Dani partition (pure)", () => {
  assert.equal(classifyPath("fastlane/metadata/android/en-US/title.txt"), "dani");
  assert.equal(classifyPath("art/marketing/icon-master.png"), "dani");
  assert.equal(classifyPath("art/sprites/x.png"), "jen");
  assert.equal(ownershipDecision("jen", "fastlane/screenshots/en-US/iphone69/a.png").block, true);
});
