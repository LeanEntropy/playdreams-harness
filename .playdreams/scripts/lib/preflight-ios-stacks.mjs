// The OPTIONAL-stack checks of the iOS source preflight. Loaded by preflight-ios-core.mjs only when
// the project declares a stack in `.playdreams/config.json` (`release.ios.stacks`), so a project
// without one pays nothing and is told nothing.
//
// Each check targets a failure that is SILENT at runtime — a build that exports, uploads and launches
// fine while a vendor SDK is inert:
//   firebase        the preset's firebase/ios_config_file and GoogleService-Info.plist must agree, and
//                   the plist's BUNDLE_ID must be this app's bundle id (a plist for another app
//                   configures Firebase perfectly happily and reports to the wrong place).
//   gameanalytics   the keys resource (usually gitignored) must exist where the export runs; CI
//                   materialises it from the GAMEANALYTICS_IOS_SECRETS_TRES_BASE64 secret.
//   native-plugins  each declared plugin path must exist, and when `tracked: true`, be committed —
//                   a binary that lives only on one machine never reaches a fresh CI clone.
// Every path is game-dir relative (`res://` accepted).
import nodeFs from "node:fs";
import { plistString } from "../verify-ipa-core.mjs";
import { execFileSyncCmd } from "./env-child.mjs";
import { BLOCKER, OK, underGame, WARNING } from "./preflight-ios-core.mjs";

export const GA_SECRET_ENV = "GAMEANALYTICS_IOS_SECRETS_TRES_BASE64";
const DEFAULT_PLIST = "GoogleService-Info.plist";

export function gitTracks(cwd, rel) {
  try {
    execFileSyncCmd("git", ["ls-files", "--error-unmatch", "--", rel], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function firebase(add, { gameDir, options, fsLike }) {
  const declared = String(options["firebase/ios_config_file"] ?? "").trim();
  const rel = declared || DEFAULT_PLIST;
  const file = underGame(gameDir, rel);
  const present = fsLike.existsSync(file);
  if (!declared && !present) {
    add(
      BLOCKER,
      "firebase-plist",
      `the firebase stack is declared, but the iOS preset sets no firebase/ios_config_file and there is no ${DEFAULT_PLIST} in the game dir`,
      `download ${DEFAULT_PLIST} for the Apple app from the Firebase console into the game dir and set firebase/ios_config_file`,
    );
    return;
  }
  if (!declared) {
    add(
      BLOCKER,
      "firebase-plist",
      `${DEFAULT_PLIST} is in the game dir but the iOS preset does not declare firebase/ios_config_file, so the export never bundles it and Firebase stays inert`,
      `set firebase/ios_config_file="res://${DEFAULT_PLIST}" in the iOS preset`,
    );
    return;
  }
  if (!present) {
    add(
      BLOCKER,
      "firebase-plist",
      `the iOS preset declares firebase/ios_config_file=${declared}, but that file is absent — the export skips it without erroring and Firebase stays inert`,
      "place the plist there (in CI, materialise it from its secret before the export step)",
    );
    return;
  }
  let xml = "";
  try {
    xml = fsLike.readFileSync(file, "utf8");
  } catch {
    /* unreadable: reported below as no BUNDLE_ID */
  }
  const bundle = plistString(xml, "BUNDLE_ID");
  const expected = String(options["application/bundle_identifier"] ?? "").trim();
  if (!bundle || bundle !== expected)
    add(
      BLOCKER,
      "firebase-plist",
      `${rel} has BUNDLE_ID ${bundle ?? "(none)"} but the iOS preset bundle id is ${expected || "(empty)"} — it describes another app`,
      "re-download the plist for THIS bundle id's Apple app from the Firebase console",
    );
  else add(OK, "firebase-plist", `${rel} is the Firebase config for ${bundle}`);
}

function gameAnalytics(add, { gameDir, config, fsLike }) {
  const ga = config.ios.gameAnalytics;
  if (!ga) {
    add(
      BLOCKER,
      "gameanalytics",
      "the gameanalytics stack is declared but release.ios.gameAnalytics.secretsFile is not set, so the keys resource cannot be checked",
      'set "gameAnalytics": { "secretsFile": "<game-dir path of the keys .tres>" } in .playdreams/config.json',
    );
    return;
  }
  if (fsLike.existsSync(underGame(gameDir, ga.secretsFile)))
    add(OK, "gameanalytics", `${ga.secretsFile} present — GameAnalytics can configure`);
  else
    add(
      BLOCKER,
      "gameanalytics",
      `${ga.secretsFile} is absent — the build would ship with GameAnalytics silently inactive`,
      `in CI, set the ${GA_SECRET_ENV} secret and decode it to ${ga.secretsFile} before the export; locally, copy the keys resource in`,
    );
}

function nativePlugins(add, { gameDir, config, fsLike, isTracked }) {
  const plugins = config.ios.nativePlugins;
  if (!plugins.length) {
    add(
      WARNING,
      "native-plugins",
      "the native-plugins stack is declared but release.ios.nativePlugins lists no path — nothing was checked",
      'list them: "nativePlugins": [{ "path": "ios/plugins/<name>", "tracked": true }]',
    );
    return;
  }
  for (const pl of plugins) {
    const rel = String(pl.path).replace(/^res:\/\//, "");
    if (!fsLike.existsSync(underGame(gameDir, rel)))
      add(
        BLOCKER,
        "native-plugins",
        `native plugin path ${rel} does not exist under the game dir`,
        "install the plugin or remove it from release.ios.nativePlugins",
      );
    else if (pl.tracked && !isTracked(gameDir, rel))
      add(
        BLOCKER,
        "native-plugins",
        `native plugin path ${rel} is not tracked by git — a fresh CI clone will not have it`,
        `commit it (git add ${rel}) or set "tracked": false if CI fetches it`,
      );
    else
      add(OK, "native-plugins", `native plugin ${rel} present${pl.tracked ? " and tracked" : ""}`);
  }
}

export function stackChecksFor({
  gameDir,
  options = {},
  config,
  fsLike = nodeFs,
  isTracked = gitTracks,
}) {
  const checks = [];
  const add = (severity, id, message, fix = "") => checks.push({ severity, id, message, fix });
  const ctx = { gameDir, options, config, fsLike, isTracked };
  if (config.ios.stacks.includes("firebase")) firebase(add, ctx);
  if (config.ios.stacks.includes("gameanalytics")) gameAnalytics(add, ctx);
  if (config.ios.stacks.includes("native-plugins")) nativePlugins(add, ctx);
  return checks;
}
