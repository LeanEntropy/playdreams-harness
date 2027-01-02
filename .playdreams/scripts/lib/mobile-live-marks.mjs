// What a live run leaves in the Android project while it runs: the dev server's address in the app's
// settings, which `cap sync` writes afresh. The permission for http that the address needs is not in the
// project at all: the harness adds it to that one build (build-process.init.gradle).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";

const SETTINGS = "android/app/src/main/assets/capacitor.config.json";
export const LIVE_VARS = {
  PLAYDREAMS_LIVE_MANIFEST: join(
    HARNESS_ROOT,
    ".playdreams/engines/web/release/mobile/live-manifest.xml",
  ),
};

export function markLive(mobile, url) {
  const file = join(mobile, SETTINGS);
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.server = { ...config.server, url };
  writeFileSync(file, JSON.stringify(config, null, 2));
}

const readUrl = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8")).server?.url ?? null;
  } catch {
    return null;
  }
};

/** The dev server's address that is still in the app's settings, or null. */
export function liveLeft(mobile) {
  const left = readUrl(join(mobile, SETTINGS));
  return left && left !== readUrl(join(mobile, "capacitor.config.json")) ? left : null;
}

// `cap run`, used by hand and killed, can leave this in the app's own manifest: Capacitor 9 declares
// Android's local network permission there while Gradle runs, under a comment of its own.
const MARKED =
  /[ \t]*<!--\s*capacitor:local-network\s*-->[ \t]*\r?\n[ \t]*<uses-permission\b[^>]*\/>[ \t]*\r?\n?/;

export function dropLocalNetwork(mobile) {
  const file = join(mobile, "android/app/src/main/AndroidManifest.xml");
  const xml = existsSync(file) && readFileSync(file, "utf8");
  if (xml && MARKED.test(xml)) writeFileSync(file, xml.replace(MARKED, ""));
}
