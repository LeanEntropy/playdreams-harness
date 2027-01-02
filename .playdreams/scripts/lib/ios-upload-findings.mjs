// ios-upload-findings — what the iOS build found and only an upload may refuse. The build goes on; the
// source preflight and export-ios.mjs write their findings down here, and verify-ipa.mjs, which runs on the
// finished .ipa before every upload, refuses because of them.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { writeJsonAtomic } from "../sprite-studio-fs.mjs";
import { uploadStop } from "./build-secrets.mjs";

export const IOS_FINDINGS_REL = `${STATE_DIR}/ios-upload-findings.json`;

const read = (root) => {
  const file = join(root, IOS_FINDINGS_REL);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};

/** Replace what `part` ("preflight", "export" or "secrets") found. An empty list clears it. */
export function saveIosFindings(root, part, findings, now = new Date()) {
  let all = {};
  try {
    all = read(root);
  } catch {
    // unreadable: written afresh
  }
  const file = join(root, IOS_FINDINGS_REL);
  writeJsonAtomic(file, { ...all, [part]: { at: now.toISOString(), findings } }, dirname(file));
}

/** The findings about the .ipa written at `mtimeMs`: those of a later build are about another app. */
export function iosUploadFindings(root, mtimeMs) {
  let all;
  try {
    all = read(root);
  } catch {
    return ["the findings of the iOS build cannot be read: export the project again"];
  }
  return Object.entries(all)
    .filter(([, p]) => !(Date.parse(p?.at) > mtimeMs))
    .flatMap(([part, p]) => {
      const findings = p?.findings ?? [];
      return part === "secrets" ? (uploadStop(root, "ios", findings) ?? []) : findings;
    });
}
