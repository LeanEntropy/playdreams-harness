import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkAsset,
  checkTextField,
  evaluateChecklist,
  flowFields,
  loadSpec,
  pngInfo,
  STORES,
  summarize,
} from "./store-spec.mjs";

// Build a minimal valid PNG buffer with a given IHDR (width/height/colorType) for pngInfo tests.
function fakePng(width, height, colorType) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(25); // 4 len + "IHDR" + 13 data (w,h,bitdepth,colortype,...)
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4);
  ihdr.writeUInt32BE(width, 8); // absolute offset 16 in the full buffer (8 sig + 8)
  ihdr.writeUInt32BE(height, 12); // offset 20
  ihdr[16] = 8; // bit depth (offset 24)
  ihdr[17] = colorType; // color type (offset 25)
  return Buffer.concat([sig, ihdr, Buffer.from([0, 0, 0])]);
}

test("both real specs load and have the expected shape", () => {
  for (const s of STORES) {
    const spec = loadSpec(s);
    assert.equal(spec.store, s);
    assert.ok(Array.isArray(spec.fields) && spec.fields.length > 0, `${s} has fields`);
    assert.ok(Array.isArray(spec.assets) && spec.assets.length > 0, `${s} has assets`);
    assert.ok(
      Array.isArray(spec.consoleOnly) && spec.consoleOnly.length > 0,
      `${s} has console-only surfaces`,
    );
    assert.ok(
      Array.isArray(spec.auth.requiredEnv) && spec.auth.requiredEnv.length > 0,
      `${s} declares auth env`,
    );
  }
});

test("play spec carries the research char limits + no-alpha feature graphic", () => {
  const play = loadSpec("play");
  const byKey = Object.fromEntries(play.fields.map((f) => [f.key, f]));
  assert.equal(byKey.title.maxChars, 30);
  assert.equal(byKey.shortDescription.maxChars, 80);
  assert.equal(byKey.fullDescription.maxChars, 4000);
  const feat = play.assets.find((a) => a.key === "featureGraphic");
  assert.equal(feat.width, 1024);
  assert.equal(feat.height, 500);
  assert.equal(feat.alpha, false);
  const icon = play.assets.find((a) => a.key === "icon");
  assert.equal(icon.width, 512);
  assert.equal(icon.alpha, true);
});

test("apple spec: 6.9in + 13in required, icon in-binary, char limits flagged [verify]", () => {
  const apple = loadSpec("apple");
  const i69 = apple.assets.find((a) => a.key === "iphone69");
  // Apple's current 6.9" capture target — the newest flagship's native resolution. The class ALSO
  // accepts 1290x2796 and 1260x2736; `sizes` is the accepted set, `captureSize` is what we shoot.
  assert.deepEqual(i69.captureSize, [1320, 2868]);
  assert.ok(
    i69.sizes.some(([w, h]) => w === 1290 && h === 2796),
    '1290x2796 is still an accepted 6.9" size, just not the capture target',
  );
  assert.equal(i69.required, true);
  const ipad = apple.assets.find((a) => a.key === "ipad13");
  assert.deepEqual(ipad.captureSize, [2064, 2752]);
  assert.ok(ipad.required);
  const i65 = apple.assets.find((a) => a.key === "iphone65");
  assert.deepEqual(i65.captureSize, [1284, 2778]);
  const icon = apple.assets.find((a) => a.key === "appIcon");
  assert.equal(icon.inBinary, true);
  // every char-limited apple field is carried as [verify] (research didn't cite them)
  for (const f of apple.fields)
    if (f.maxChars) assert.equal(f.verify, true, `${f.key} maxChars must be [verify]`);
});

// `sizes` is the ACCEPTED SET (array order means nothing); `captureSize` is the single dimension the
// capture tooling shoots at. This guard keeps the two from silently disagreeing: every multi-size slot
// in every store spec must declare a captureSize that is a member of `sizes` AND the largest of them.
test("every multi-size slot declares a captureSize that is the largest accepted size", () => {
  for (const s of STORES) {
    for (const a of loadSpec(s).assets) {
      if (!Array.isArray(a.sizes) || !a.sizes.length) continue;
      assert.ok(Array.isArray(a.captureSize), `${s}/${a.key} must declare captureSize`);
      const [cw, ch] = a.captureSize;
      assert.ok(
        a.sizes.some(([w, h]) => w === cw && h === ch),
        `${s}/${a.key} captureSize ${cw}x${ch} must be one of the accepted sizes`,
      );
      const maxArea = Math.max(...a.sizes.map(([w, h]) => w * h));
      assert.equal(cw * ch, maxArea, `${s}/${a.key} captureSize must be the largest accepted size`);
    }
  }
});

test("pngInfo reads dimensions + alpha from IHDR", () => {
  assert.deepEqual(pngInfo(fakePng(512, 512, 6)), {
    width: 512,
    height: 512,
    colorType: 6,
    alpha: true,
  });
  assert.equal(pngInfo(fakePng(1024, 500, 2)).alpha, false);
  assert.equal(pngInfo(Buffer.from("not a png")), null);
});

test("checkTextField counts code points and flags over-limit", () => {
  assert.equal(checkTextField("hello\n", 30).chars, 5);
  assert.equal(checkTextField("", 30).empty, true);
  assert.equal(checkTextField("x".repeat(31), 30).over, true);
  assert.equal(checkTextField("x".repeat(30), 30).over, false);
});

test("checkAsset validates count, exact size, alpha, aspect", () => {
  const iconSpec = { width: 512, height: 512, alpha: true, count: [1, 1] };
  assert.equal(
    checkAsset(iconSpec, [{ name: "icon.png", width: 512, height: 512, alpha: true }]).ok,
    true,
  );
  assert.equal(checkAsset(iconSpec, [{ name: "icon.png", width: 256, height: 256 }]).ok, false);
  const featSpec = { width: 1024, height: 500, alpha: false, count: [1, 1] };
  assert.equal(
    checkAsset(featSpec, [{ name: "f.png", width: 1024, height: 500, alpha: true }]).ok,
    false,
    "alpha rejected",
  );
  const phone = { minDim: 320, maxDim: 3840, maxAspect: 2.0, count: [2, 8] };
  assert.equal(
    checkAsset(phone, [
      { name: "a", width: 1080, height: 1920 },
      { name: "b", width: 1080, height: 1920 },
    ]).ok,
    true,
  );
  assert.equal(
    checkAsset(phone, [{ name: "a", width: 200, height: 400 }]).ok,
    false,
    "count<2 and min side",
  );
});

test("checkAsset accepts an apple screenshot in any listed size (portrait or transposed)", () => {
  const spec = {
    sizes: [
      [1290, 2796],
      [1320, 2868],
    ],
    count: [1, 10],
  };
  assert.equal(checkAsset(spec, [{ name: "s", width: 1290, height: 2796 }]).ok, true);
  assert.equal(
    checkAsset(spec, [{ name: "s", width: 2796, height: 1290 }]).ok,
    true,
    "landscape transposed",
  );
  assert.equal(checkAsset(spec, [{ name: "s", width: 1000, height: 2000 }]).ok, false);
});

test("evaluateChecklist blocks on a missing required field, passes when satisfied", () => {
  const play = loadSpec("play");
  const empty = evaluateChecklist({ spec: play, flow: "new", present: {} });
  assert.equal(empty.summary.ready, false);
  assert.ok(empty.summary.blocked.includes("title"));
  // console-only surfaces (Data Safety is a first-submission concern) surface as manual reminders, never blockers
  assert.ok(empty.summary.manualReminders.includes("dataSafety"));
  assert.ok(empty.items.some((i) => i.kind === "console" && i.status === "manual"));

  const present = {
    fields: {
      title: { locales: { "en-US": { chars: 12 } } },
      shortDescription: { locales: { "en-US": { chars: 40 } } },
      fullDescription: { locales: { "en-US": { chars: 900 } } },
    },
    assets: {
      icon: [{ name: "icon.png", width: 512, height: 512, alpha: true }],
      featureGraphic: [{ name: "featureGraphic.png", width: 1024, height: 500, alpha: false }],
      phoneScreenshots: [
        { name: "1.png", width: 1080, height: 1920 },
        { name: "2.png", width: 1080, height: 1920 },
      ],
    },
  };
  // Play carries a required runtime-launch gate — a satisfied listing is ready only WITH launch evidence.
  const ok = evaluateChecklist({
    spec: play,
    flow: "update",
    present,
    runtimeLaunch: { status: "ok" },
  });
  assert.equal(ok.summary.ready, true, JSON.stringify(ok.summary.blocked));
});

test("Play runtime-launch item appears only with a binary verdict; missing/fail block, ok/override pass", () => {
  const play = loadSpec("play");
  const present = {
    fields: {
      title: { locales: { "en-US": { chars: 12 } } },
      shortDescription: { locales: { "en-US": { chars: 40 } } },
      fullDescription: { locales: { "en-US": { chars: 900 } } },
    },
    assets: {
      icon: [{ name: "icon.png", width: 512, height: 512, alpha: true }],
      featureGraphic: [{ name: "featureGraphic.png", width: 1024, height: 500, alpha: false }],
      phoneScreenshots: [
        { name: "1.png", width: 1080, height: 1920 },
        { name: "2.png", width: 1080, height: 1920 },
      ],
    },
  };
  // Listing-only check (no binary in scope): no runtime item — the listing alone can be green.
  const listingOnly = evaluateChecklist({ spec: play, flow: "update", present });
  assert.ok(!listingOnly.items.some((i) => i.key === "runtimeLaunch"));
  assert.equal(listingOnly.summary.ready, true, JSON.stringify(listingOnly.summary.blocked));
  // Binary in scope, evidence absent (caller supplies fail-closed "missing") ⇒ blocked ⇒ validate exits 1.
  const missing = evaluateChecklist({
    spec: play,
    flow: "update",
    present,
    runtimeLaunch: { status: "missing" },
  });
  const rl = missing.items.find((i) => i.key === "runtimeLaunch");
  assert.equal(rl.status, "missing");
  assert.equal(rl.required, true);
  assert.ok(missing.summary.blocked.includes("runtimeLaunch"));
  assert.equal(missing.summary.ready, false);
  // fail also blocks; ok and a scoped override both pass.
  const ready = (status) =>
    evaluateChecklist({ spec: play, flow: "update", present, runtimeLaunch: { status } }).summary
      .ready;
  assert.equal(ready("fail"), false);
  assert.equal(ready("ok"), true);
  assert.equal(ready("override"), true);
});

test("Apple carries NO runtime-launch item even when a verdict is supplied (Android-only gate)", () => {
  const apple = loadSpec("apple");
  const r = evaluateChecklist({
    spec: apple,
    flow: "new",
    present: {},
    runtimeLaunch: { status: "ok" },
  });
  assert.ok(!r.items.some((i) => i.key === "runtimeLaunch"));
});

test("summarize passes ok/override and blocks missing/fail runtime items", () => {
  const base = { key: "runtimeLaunch", kind: "runtime", required: true };
  assert.equal(summarize([{ ...base, status: "ok" }]).ready, true);
  assert.equal(summarize([{ ...base, status: "override" }]).ready, true);
  assert.deepEqual(summarize([{ ...base, status: "missing" }]).blocked, ["runtimeLaunch"]);
  assert.deepEqual(summarize([{ ...base, status: "fail" }]).blocked, ["runtimeLaunch"]);
});

test("evaluateChecklist fails a field that exceeds its char limit", () => {
  const play = loadSpec("play");
  const present = { fields: { title: { locales: { "en-US": { chars: 45 } } } } };
  const r = evaluateChecklist({ spec: play, flow: "update", present });
  const title = r.items.find((i) => i.key === "title");
  assert.equal(title.status, "fail");
  assert.match(title.detail, /over 30/);
});

test("apple in-binary icon is a manual check, not a missing-file block", () => {
  const apple = loadSpec("apple");
  const r = evaluateChecklist({ spec: apple, flow: "new", present: {} });
  const icon = r.items.find((i) => i.key === "appIcon");
  assert.equal(icon.status, "manual");
  assert.ok(!r.summary.blocked.includes("appIcon"));
});

test("flow filtering: privacyPolicyUrl is new-only; whatsNew is update-only", () => {
  const apple = loadSpec("apple");
  assert.ok(flowFields(apple, "new").some((f) => f.key === "privacyPolicyUrl"));
  assert.ok(!flowFields(apple, "update").some((f) => f.key === "privacyPolicyUrl"));
  assert.ok(flowFields(apple, "update").some((f) => f.key === "whatsNew"));
});

test("summarize counts and blocks correctly", () => {
  const items = [
    { key: "a", required: true, status: "ok" },
    { key: "b", required: true, status: "missing" },
    { key: "c", required: false, status: "absent-optional" },
    { key: "d", required: false, status: "manual" },
  ];
  const s = summarize(items);
  assert.deepEqual(s.blocked, ["b"]);
  assert.equal(s.ready, false);
  assert.deepEqual(s.manualReminders, ["d"]);
});

// A whole PNG chunk: 4-byte length, 4-byte type, data, 4-byte CRC (zeroed; pngInfo does not check it).
function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4);
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

test("pngInfo reports alpha for a tRNS chunk", () => {
  const ihdrOnly = fakePng(1320, 2868, 2).subarray(0, 33); // sig + the complete IHDR chunk
  const withTrns = Buffer.concat([ihdrOnly, chunk("tRNS", Buffer.alloc(6)), chunk("IDAT")]);
  assert.equal(pngInfo(withTrns).alpha, true, "colorType 2 + tRNS carries transparency");
  const plain = Buffer.concat([ihdrOnly, chunk("IDAT")]);
  assert.equal(pngInfo(plain).alpha, false);
  // Only a tRNS BEFORE the image data counts — that is where the PNG spec puts it.
  const late = Buffer.concat([ihdrOnly, chunk("IDAT"), chunk("tRNS", Buffer.alloc(6))]);
  assert.equal(pngInfo(late).alpha, false);
  // A truncated chunk table must not throw.
  assert.equal(pngInfo(Buffer.concat([ihdrOnly, Buffer.from([0, 0, 0, 9, 116])])).alpha, false);
});
