// The PURE half of the iOS Tier-0 gate: the small plist reader and every finding rule. Split from
// verify-ipa.mjs for the 300-line house limit and RE-EXPORTED there, so importers and tests keep one
// import site.
//
// Nothing here touches disk or reads a credential: it takes already-extracted text/objects and returns
// findings. `unasserted` is a first-class severity throughout — a check that could not run must never
// be counted as a pass.

// Version strings a template leaves behind. Shipping one is not a crash — it is a build nobody can
// tell apart from the last one, which is how an unfixed bug gets re-approved.
const PLACEHOLDER_VERSION = new Set(["", "0.0.0", "1.0.0-placeholder", "changeme", "TODO"]);

// ── a deliberately small XML-plist reader ────────────────────────────────────
// Only the handful of keys this gate reasons about, so there is no parser to be subtly wrong. A
// provisioning profile is a CMS/DER blob with a plain XML plist inside it, which is why this stays
// pure and cross-platform while the binary Info.plist needs macOS `plutil`.

const afterKey = (xml, key) => {
  const i = String(xml).indexOf(`<key>${key}</key>`);
  return i < 0 ? null : String(xml).slice(i + `<key>${key}</key>`.length);
};

export function plistString(xml, key) {
  const rest = afterKey(xml, key);
  const m = rest && /^\s*<string>([\s\S]*?)<\/string>/.exec(rest);
  return m ? m[1] : null;
}

export function plistDate(xml, key) {
  const rest = afterKey(xml, key);
  const m = rest && /^\s*<date>([\s\S]*?)<\/date>/.exec(rest);
  return m ? m[1] : null;
}

// null = the key is absent, which is a DIFFERENT answer from false and is reported as one.
export function plistBool(xml, key) {
  const rest = afterKey(xml, key);
  if (!rest) return null;
  const m = /^\s*<(true|false)\s*\/>/.exec(rest);
  return m ? m[1] === "true" : null;
}

export function plistArrayStrings(xml, key) {
  const rest = afterKey(xml, key);
  const m = rest && /^\s*<array>([\s\S]*?)<\/array>/.exec(rest);
  if (!m) return null;
  return [...m[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((x) => x[1]);
}

// The XML payload inside a `.mobileprovision`. Fail-CLOSED: an unreadable profile blocks, because a
// profile this gate cannot open is a profile whose expiry and entitlements it cannot check.
export function extractProfileXml(bytes) {
  const text = Buffer.from(bytes).toString("latin1");
  const start = text.indexOf("<?xml");
  const end = text.lastIndexOf("</plist>");
  if (start < 0 || end < 0 || end <= start) return null;
  return text.slice(start, end + "</plist>".length);
}

// ── findings ─────────────────────────────────────────────────────────────────
// Each finding is {id, severity: "block"|"warn"|"unasserted", detail}. `unasserted` exists so a check
// that could not run is never silently counted as a pass — the single failure mode this whole file is
// a reaction to.
export const block = (id, detail) => ({ id, severity: "block", detail });
export const warn = (id, detail) => ({ id, severity: "warn", detail });
export const unasserted = (id, detail) => ({ id, severity: "unasserted", detail });

// The bundle layout, straight from the zip's entry names. A malformed or multi-app payload blocks.
export function layoutFindings(entries) {
  const norm = entries.map((e) => String(e).replaceAll("\\", "/"));
  const apps = [
    ...new Set(norm.map((e) => /^Payload\/([^/]+\.app)\//.exec(e)?.[1]).filter(Boolean)),
  ];
  if (!apps.length)
    return {
      findings: [block("payload", "no Payload/<name>.app/ in the archive — this is not an .ipa")],
      appDir: null,
    };
  if (apps.length > 1)
    return {
      findings: [
        block(
          "payload",
          `${apps.length} .app bundles in Payload/ (${apps.join(", ")}) — ambiguous artifact`,
        ),
      ],
      appDir: null,
    };
  const appDir = `Payload/${apps[0]}`;
  const findings = [];
  const has = (suffix) => norm.some((e) => e === `${appDir}/${suffix}`);
  if (!has("Info.plist")) findings.push(block("info-plist", `no ${appDir}/Info.plist`));
  if (!has("embedded.mobileprovision"))
    findings.push(
      block(
        "profile-absent",
        `no ${appDir}/embedded.mobileprovision — the artifact carries no distribution profile`,
      ),
    );
  if (!norm.some((e) => e.startsWith(`${appDir}/_CodeSignature/`)))
    findings.push(
      block("unsigned", `no ${appDir}/_CodeSignature/ — the bundle is not code-signed at all`),
    );
  // Godot ships game data either as a sibling .pck or embedded in the executable; only the ABSENCE of
  // both is interesting, and only as a warning since embedding is a legitimate configuration.
  if (!norm.some((e) => e.startsWith(`${appDir}/`) && e.endsWith(".pck")))
    findings.push(
      warn(
        "pck",
        "no .pck in the bundle — fine if the pack is embedded in the executable, a black screen if it is not",
      ),
    );
  return { findings, appDir };
}

// Info.plist, already decoded to a plain object.
export function infoFindings(info, { bundleId = null } = {}) {
  const findings = [];
  const id = info?.CFBundleIdentifier ?? null;
  if (!id) findings.push(block("bundle-id", "Info.plist declares no CFBundleIdentifier"));
  else if (!bundleId)
    findings.push(
      unasserted(
        "bundle-id",
        `artifact declares "${id}"; no expected id was supplied to compare it against`,
      ),
    );
  else if (id !== bundleId)
    findings.push(
      block("bundle-id", `artifact declares "${id}" but the project expects "${bundleId}"`),
    );
  const short = String(info?.CFBundleShortVersionString ?? "");
  const build = String(info?.CFBundleVersion ?? "");
  if (PLACEHOLDER_VERSION.has(short))
    findings.push(
      block(
        "short-version",
        `CFBundleShortVersionString is "${short}" — a placeholder or empty marketing version`,
      ),
    );
  if (PLACEHOLDER_VERSION.has(build))
    findings.push(
      block(
        "build-version",
        `CFBundleVersion is "${build}" — App Store Connect rejects a duplicate or empty build number`,
      ),
    );
  if (!info?.CFBundleExecutable)
    findings.push(block("executable", "Info.plist names no CFBundleExecutable"));
  if (!info?.MinimumOSVersion)
    findings.push(
      warn("min-os", "no MinimumOSVersion — the deployment target is whatever Xcode defaulted to"),
    );
  if (info?.ITSAppUsesNonExemptEncryption === undefined)
    findings.push(
      warn(
        "encryption",
        "no ITSAppUsesNonExemptEncryption — every TestFlight build then waits on a manual export-compliance answer before testers can install it",
      ),
    );
  const caps = info?.UIRequiredDeviceCapabilities;
  if (Array.isArray(caps) && !caps.includes("arm64"))
    findings.push(
      warn("arm64", `UIRequiredDeviceCapabilities is [${caps.join(", ")}] and does not list arm64`),
    );
  return findings;
}

// Apple refuses an upload built with an SDK older than its current floor. `name` is DTSDKName
// ("iphoneos26.0"), which Xcode writes into every app it builds.
export function sdkFindings(name, floor) {
  const min = Number(floor);
  if (!(min > 0)) return [];
  const major = Number(/^iphoneos(\d+)/.exec(name ?? "")?.[1]);
  if (!major) return [unasserted("sdk", "the app does not say which iOS SDK built it")];
  if (major >= min) return [];
  return [block("sdk", `built with the iOS ${major} SDK, but Apple requires ${min} or newer`)];
}

// The embedded provisioning profile: is it a DISTRIBUTION profile, for this team and this app, and
// still valid? `get-task-allow=true` is the one that matters most — it means a DEVELOPMENT profile was
// shipped as a release build, which App Store processing rejects after the upload has already run.
export function profileFindings(xml, { bundleId = null, teamId = null, now = new Date() } = {}) {
  const findings = [];
  if (!xml)
    return [block("profile-parse", "the embedded provisioning profile could not be parsed")];
  const exp = plistDate(xml, "ExpirationDate");
  const expMs = exp ? Date.parse(exp) : Number.NaN;
  if (!Number.isFinite(expMs))
    findings.push(block("profile-expiry", "the profile declares no readable ExpirationDate"));
  else if (expMs <= now.getTime())
    findings.push(block("profile-expiry", `the embedded profile EXPIRED on ${exp}`));
  else if (expMs - now.getTime() < 14 * 86400000)
    findings.push(warn("profile-expiry", `the embedded profile expires on ${exp} — under 14 days`));
  const teams = plistArrayStrings(xml, "TeamIdentifier") ?? [];
  if (!teams.length) findings.push(block("profile-team", "the profile names no TeamIdentifier"));
  else if (!teamId)
    findings.push(
      unasserted(
        "profile-team",
        `profile team is ${teams.join(", ")}; no expected team id was supplied`,
      ),
    );
  else if (!teams.includes(teamId))
    findings.push(
      block("profile-team", `profile team is ${teams.join(", ")}, not the expected ${teamId}`),
    );
  const getTaskAllow = plistBool(xml, "get-task-allow");
  if (getTaskAllow === true)
    findings.push(
      block(
        "profile-development",
        "the embedded profile has get-task-allow=true — that is a DEVELOPMENT profile; App Store processing rejects it after the upload",
      ),
    );
  else if (getTaskAllow === null)
    findings.push(
      warn(
        "profile-development",
        "the profile declares no get-task-allow entitlement, so development-vs-distribution could not be decided",
      ),
    );
  // `application-identifier` is `<TEAMID>.<bundle-id>`, and a wildcard profile ends in `.*`. Strip the
  // team prefix and compare the rest — string work, so there is no regex to escape wrong.
  const appId = plistString(xml, "application-identifier");
  if (appId && bundleId) {
    const scoped = appId.replace(/^[^.]+\./, "");
    const covers =
      scoped === bundleId ||
      scoped === "*" ||
      (scoped.endsWith(".*") && bundleId.startsWith(scoped.slice(0, -1)));
    if (!covers)
      findings.push(
        block(
          "profile-appid",
          `the profile's application-identifier "${appId}" does not cover the bundle id "${bundleId}"`,
        ),
      );
  }
  return findings;
}

export const PROFILE_FIELDS = {
  name: "Name",
  uuid: "UUID",
  team: "TeamIdentifier",
  expiry: "ExpirationDate",
};

// One value out of a `.mobileprovision`, for the archive step. The export-options plist wants the
// profile's NAME, and having the operator retype it is how a build gets signed with last quarter's
// profile — so the value is read from the file that is actually being used.
export function profileField(xml, field) {
  const key = PROFILE_FIELDS[field];
  if (!key)
    throw new Error(
      `verify-ipa: unknown profile field "${field}" (${Object.keys(PROFILE_FIELDS).join("|")})`,
    );
  if (field === "team") return (plistArrayStrings(xml, key) ?? [])[0] ?? null;
  if (field === "expiry") return plistDate(xml, key);
  return plistString(xml, key);
}
