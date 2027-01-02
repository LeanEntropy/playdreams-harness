// Tier 0 for iOS: the STATIC gate on the signed `.ipa` the CI job just built, run in the job, before
// anything is uploaded. It is the closest honest analogue of the Android Tier-0 manifest gate — same
// question ("are the shipped bytes structurally shippable?"), different container.
//
//   node verify-ipa.mjs --artifact <path.ipa> [--bundle-id <id>] [--team-id <id>] [--sdk-floor <n>] [--json]
//
// It also refuses for what the build itself only warned about: the findings of the source preflight and of
// export-ios.mjs (lib/ios-upload-findings.mjs), and an iOS SDK below --sdk-floor (default: the workflow's
// XCODE_SDK_FLOOR).
//
// WHAT IT DOES NOT DO, stated here because the omission is the point. It does NOT prove the app
// launches or renders. There is no iOS analogue of the Android Tier-1 launch+render smoke in this
// harness: `adb` has no counterpart a CI runner can use on real hardware, and an `xcrun simctl`
// simulator run is precisely the false-pass class Tier 1 exists to reject (a software GL context wins
// boot races real hardware loses). A green run here means "this artifact is well-formed, correctly
// signed for distribution, and not expired" — nothing about whether it works. See `_ios-export.md`.
//
// CREDENTIALS: it reads the provisioning profile ALREADY EMBEDDED in the artifact — public metadata
// that ships to every device. It never reads a keychain, a `.p12`, a `.p8`, or a private key, and it
// prints no key material. The team id it compares against is a public identifier.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { listAabEntries, readAabEntriesBytes } from "./audit-package-io.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { iosUploadFindings } from "./lib/ios-upload-findings.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { repoRoot } from "./paths.mjs";
import {
  block,
  extractProfileXml,
  infoFindings,
  layoutFindings,
  PROFILE_FIELDS,
  plistArrayStrings,
  plistBool,
  plistString,
  profileField,
  profileFindings,
  sdkFindings,
  unasserted,
} from "./verify-ipa-core.mjs";

// The pure half lives in verify-ipa-core.mjs (300-line house limit); re-exported so importers and
// tests keep the single import site they had before the split.
export * from "./verify-ipa-core.mjs";

// ── I/O ──────────────────────────────────────────────────────────────────────

// Decode a binary Info.plist. `plutil` is macOS-only and that is fine: the `.ipa` only exists on the
// macOS runner. On any other OS this returns null and the caller reports the checks as UNASSERTED
// rather than passing them — the harness's scaffolding and docs stay cross-platform, only this one
// runtime step is Mac-bound.
export function decodePlist(bytes, { runner = execFileSync } = {}) {
  const text = Buffer.from(bytes).toString("utf8");
  if (text.trimStart().startsWith("<?xml")) return { ok: true, xml: text, obj: null };
  const dir = makeProjectTempDir("verify-ipa-");
  const f = path.join(dir, "Info.plist");
  try {
    writeFileSync(f, Buffer.from(bytes));
    const json = runner("plutil", ["-convert", "json", "-o", "-", f], { encoding: "utf8" });
    return { ok: true, xml: null, obj: JSON.parse(json) };
  } catch (e) {
    return {
      ok: false,
      reason: `plutil could not decode the binary Info.plist (${String(e?.message ?? e).split("\n")[0]})`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifyIpa(
  artifactPath,
  {
    bundleId = null,
    teamId = null,
    sdkFloor = null,
    buildFindings = [],
    now = new Date(),
    readFileFn = readFileSync,
  } = {},
) {
  if (!existsSync(artifactPath))
    return { ok: false, findings: [block("artifact", `no artifact at ${artifactPath}`)] };
  let entries;
  try {
    entries = listAabEntries(artifactPath, { readFileFn });
  } catch (e) {
    return {
      ok: false,
      findings: [block("artifact", `could not read the .ipa as a ZIP: ${String(e?.message ?? e)}`)],
    };
  }
  const { findings, appDir } = layoutFindings(entries);
  for (const text of buildFindings) findings.push(block("build-finding", text));
  if (!appDir) return { ok: false, findings };
  let blobs;
  try {
    blobs = readAabEntriesBytes(artifactPath, {
      match: (n) => n === `${appDir}/Info.plist` || n === `${appDir}/embedded.mobileprovision`,
      readFileFn,
    });
  } catch (e) {
    findings.push(
      block("artifact", `could not extract the bundle metadata: ${String(e?.message ?? e)}`),
    );
    return { ok: false, findings };
  }
  const info = blobs.find((b) => b.name.endsWith("Info.plist"));
  if (info) {
    const decoded = decodePlist(info.bytes);
    if (!decoded.ok)
      findings.push(
        unasserted(
          "info-plist",
          `${decoded.reason} — every Info.plist check was SKIPPED, not passed`,
        ),
      );
    else if (decoded.obj)
      findings.push(
        ...infoFindings(decoded.obj, { bundleId }),
        ...sdkFindings(decoded.obj.DTSDKName, sdkFloor),
      );
    else
      findings.push(
        ...infoFindings(
          {
            CFBundleIdentifier: plistString(decoded.xml, "CFBundleIdentifier"),
            CFBundleShortVersionString: plistString(decoded.xml, "CFBundleShortVersionString"),
            CFBundleVersion: plistString(decoded.xml, "CFBundleVersion"),
            CFBundleExecutable: plistString(decoded.xml, "CFBundleExecutable"),
            MinimumOSVersion: plistString(decoded.xml, "MinimumOSVersion"),
            ITSAppUsesNonExemptEncryption:
              plistBool(decoded.xml, "ITSAppUsesNonExemptEncryption") ?? undefined,
            UIRequiredDeviceCapabilities: plistArrayStrings(
              decoded.xml,
              "UIRequiredDeviceCapabilities",
            ),
          },
          { bundleId },
        ),
        ...sdkFindings(plistString(decoded.xml, "DTSDKName"), sdkFloor),
      );
  }
  const prof = blobs.find((b) => b.name.endsWith("embedded.mobileprovision"));
  if (prof)
    findings.push(...profileFindings(extractProfileXml(prof.bytes), { bundleId, teamId, now }));
  return { ok: !findings.some((f) => f.severity === "block"), appDir, findings };
}

export function parseArgs(argv) {
  const a = {
    command: "verify",
    artifact: null,
    file: null,
    field: "name",
    bundleId: null,
    teamId: null,
    json: false,
  };
  let i = 0;
  if (argv[0] === "profile" || argv[0] === "verify") a.command = argv[i++];
  for (; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--artifact") a.artifact = argv[++i];
    else if (v === "--file") a.file = argv[++i];
    else if (v === "--field") a.field = argv[++i];
    else if (v === "--bundle-id") a.bundleId = argv[++i];
    else if (v === "--team-id") a.teamId = argv[++i];
    else if (v === "--sdk-floor") a.sdkFloor = argv[++i];
    else if (v === "--json") a.json = true;
    else throw new Error(`verify-ipa: unknown argument "${v}"`);
  }
  if (a.command === "profile") {
    if (!a.file) throw new Error("verify-ipa profile: --file <path.mobileprovision> is required");
    if (!PROFILE_FIELDS[a.field])
      throw new Error(`verify-ipa profile: unknown --field "${a.field}"`);
  } else if (!a.artifact) throw new Error("verify-ipa: --artifact <path.ipa> is required");
  return a;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(1);
  }
  if (args.command === "profile") {
    const xml = extractProfileXml(readFileSync(path.resolve(args.file)));
    if (!xml) {
      console.error(`[verify-ipa] could not parse a plist out of ${args.file}`);
      process.exit(1);
    }
    const value = profileField(xml, args.field);
    if (value == null) {
      console.error(`[verify-ipa] the profile declares no ${PROFILE_FIELDS[args.field]}`);
      process.exit(1);
    }
    console.log(value);
    process.exit(0);
  }
  const file = path.resolve(args.artifact);
  const builtAt = existsSync(file) ? statSync(file).mtimeMs : Date.now();
  const r = verifyIpa(file, {
    bundleId: args.bundleId,
    teamId: args.teamId,
    sdkFloor: args.sdkFloor ?? process.env.XCODE_SDK_FLOOR ?? null,
    buildFindings: iosUploadFindings(repoRoot(import.meta.url), builtAt),
  });
  if (args.json) console.log(JSON.stringify(r, null, 2));
  else {
    for (const f of r.findings)
      console.log(
        `${f.severity === "block" ? "[X]" : f.severity === "warn" ? "  ~" : "  ?"} ${f.id}: ${f.detail}`,
      );
    const un = r.findings.filter((f) => f.severity === "unasserted").length;
    console.log(
      `[verify-ipa] ${r.ok ? "[V] Tier 0 (iOS) PASSED" : "[X] Tier 0 (iOS) BLOCKED"}${un ? ` — ${un} check(s) UNASSERTED (skipped, not passed)` : ""}`,
    );
    // The caveat rides on the PASS only. On a block it is noise, and it would soften the one line the
    // operator has to act on.
    if (r.ok)
      console.log(
        "[verify-ipa] this says the artifact is well-formed and signed for distribution. It does NOT say it launches or renders — there is no iOS Tier 1.",
      );
  }
  process.exit(r.ok ? 0 : 1);
}
