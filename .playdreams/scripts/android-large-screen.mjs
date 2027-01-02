// Tier-0 manifest assertion: the app declares itself a GAME, so Android 16+ keeps its orientation,
// resizability and aspect-ratio locks on large screens.
//
// THE RULE (developer.android.com/about/versions/16/behavior-changes-16, and
// /develop/adaptive-apps/guides/app-orientation-aspect-ratio-resizability): for apps targeting
// API 36+, `screenOrientation`, `resizeableActivity="false"`, `minAspectRatio`, `maxAspectRatio` and
// `setRequestedOrientation()` are IGNORED on displays with smallest width >= 600dp (tablets, foldable
// inner screens, desktop windowing) — the app fills the window, no pillarboxing. Exceptions: games
// "based on the android:appCategory flag", a user opting in via the device aspect-ratio settings, and
// displays below sw600dp. The temporary PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY opt-out stops
// working at API 37; the GAME exemption does not (the Android 17 page still lists it).
//
// Accepted values: `game` (source / merged manifest) or `0` (= ApplicationInfo.CATEGORY_GAME, which is
// how `bundletool dump manifest` prints the compiled enum). `android:isGame="true"` alone does NOT
// pass: it is deprecated since API 26 and the docs key the exemption on appCategory only.
//
// Severity: targetSdk >= 36 without the category is a HARD FAIL — a portrait-locked game is forced to
// fill a landscape tablet window, so its fixed layout stretches or clips, and API 36 is Play's target
// floor for new apps and updates since 2026-08-31, so every shippable build is affected. Below 36 it is
// advisory (skipped, never a pass of the rule). Category absent AND targetSdk unknown is
// UNVERIFIABLE (ok:false) — never a pass.
import { findAll, manifestNode } from "./manifest-xml.mjs";

export const LARGE_SCREEN_TARGET_SDK = 36;
export const CHECK_NAME = "large-screen:app-category-game";
const FIX =
  'Fix: Godot export preset `package/app_category=2` (Game, the engine default); Unity Player Settings › Other Settings › App Category = Game (Unity 6.3+; adds android:appCategory="game"); a hand-written manifest: <application android:appCategory="game">.';

// PURE: is this `android:appCategory` value the GAME category?
export function isGameCategory(value) {
  return /^(game|0|0x0+)$/i.test(String(value ?? "").trim());
}

// PURE: the check over decoded manifest XML (or an already-parsed manifest node).
export function appCategoryGameCheck(xmlOrNode) {
  const manifest = typeof xmlOrNode === "string" ? manifestNode(xmlOrNode) : xmlOrNode;
  const app = manifest.children.find((c) => c.tag === "application") || { attrs: {} };
  const cat = app.attrs["android:appCategory"];
  const isGameAttr = app.attrs["android:isGame"];
  const rawTarget = findAll(manifest, "uses-sdk")[0]?.attrs["android:targetSdkVersion"];
  const target = Number(rawTarget);
  const known = rawTarget !== undefined && Number.isFinite(target);
  const catText = cat === undefined ? "android:appCategory absent" : `android:appCategory=${cat}`;
  const isGameNote =
    isGameAttr === "true" ? " (android:isGame=true is deprecated and does not count)" : "";

  if (isGameCategory(cat))
    return {
      name: CHECK_NAME,
      ok: true,
      evidence: `${catText} (game) — exempt from the Android 16 large-screen orientation/aspect override`,
    };
  if (!known)
    return {
      name: CHECK_NAME,
      ok: false,
      unverifiable: true,
      evidence: `${catText}${isGameNote} and no targetSdkVersion in the decoded manifest — cannot tell whether the API ${LARGE_SCREEN_TARGET_SDK} large-screen override applies. ${FIX}`,
    };
  if (target < LARGE_SCREEN_TARGET_SDK)
    return {
      name: CHECK_NAME,
      ok: true,
      skipped: true,
      evidence: `WARN: ${catText}${isGameNote}; targetSdk=${target} < ${LARGE_SCREEN_TARGET_SDK} so not affected yet — becomes a FAIL at targetSdk ${LARGE_SCREEN_TARGET_SDK} (Play floor since 2026-08-31). ${FIX}`,
    };
  return {
    name: CHECK_NAME,
    ok: false,
    evidence: `${catText}${isGameNote} at targetSdk=${target}: on sw600dp+ screens Android ignores screenOrientation, resizeableActivity and min/maxAspectRatio — a locked game is stretched to fill the window. ${FIX}`,
  };
}
