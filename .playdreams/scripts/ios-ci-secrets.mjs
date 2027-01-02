// The GitHub secrets the scaffolded iOS workflows read, as DATA, so the guide, the CLI and the
// preflight cannot drift apart. NAMES and provenance only — no value ever passes through this module.
//
// SECRETS is the TestFlight workflow's set (ios-testflight.yml); LISTING_SECRETS is the listing
// workflow's (ios-listing.yml), which signs nothing and so needs only the App Store Connect API key.

// Every secret the emitted TestFlight workflow reads, with what it is and where it comes from. This
// table is the operator's whole setup checklist.
export const SECRETS = [
  {
    name: "APPLE_TEAM_ID",
    what: "the 10-character Apple Developer team id",
    where: "Apple Developer > Membership",
    scope: "one Apple team",
    level: "org",
  },
  {
    name: "IOS_DIST_P12_BASE64",
    what: "base64 of the Apple Distribution certificate + private key (.p12)",
    where: "Keychain Access > export the distribution identity; `base64 -i dist.p12`",
    scope: "per studio",
    level: "org",
  },
  {
    name: "IOS_DIST_P12_PASSWORD",
    what: "the password set when exporting that .p12",
    where: "chosen at export time",
    scope: "per studio",
    level: "org",
  },
  {
    name: "IOS_PROFILE_BASE64",
    what: "base64 of the App Store provisioning profile (.mobileprovision)",
    where: "Apple Developer > Profiles; `base64 -i profile.mobileprovision`",
    scope: "per bundle id — NOT reusable across apps",
    level: "repo",
  },
  {
    name: "APPLE_ASC_KEY_ID",
    what: "App Store Connect API key id",
    where: "App Store Connect > Users and Access > Integrations",
    scope: "one Apple account",
    level: "org",
  },
  {
    name: "APPLE_ASC_ISSUER_ID",
    what: "App Store Connect API issuer id",
    where: "the same Integrations page",
    scope: "one Apple account",
    level: "org",
  },
  {
    name: "APPLE_ASC_KEY_P8_BASE64",
    what: "base64 of the App Store Connect API private key (.p8)",
    where: "downloadable ONCE at key creation; `base64 -i AuthKey_XXXX.p8`",
    scope: "one Apple account — a FULL-ACCOUNT credential",
    level: "org",
  },
];

// The listing workflow's secrets: the App Store Connect API key, the same rows as above.
const LISTING_NAMES = ["APPLE_ASC_KEY_ID", "APPLE_ASC_ISSUER_ID", "APPLE_ASC_KEY_P8_BASE64"];
export const LISTING_SECRETS = SECRETS.filter((s) => LISTING_NAMES.includes(s.name));

// The operator's own commands. Names and shapes only — every value is typed by the person who holds
// the credential, into their own shell, and never passes through this process.
export function secretCommands(secrets = SECRETS) {
  // ORG secrets are the publisher's (one Apple team, shared by every game repo); REPO secrets are
  // this app's. The SCOPE is on every line: "which of these can I reuse, and which can ship a build
  // for every app I own" is the question an operator most needs answered here.
  return secrets.map((s) =>
    s.level === "org"
      ? `gh secret set ${s.name} --org <your-org> --visibility selected --repos <this-repo>   # ORG secret: ${s.what} — ${s.where} [scope: ${s.scope}]`
      : `gh secret set ${s.name}   # REPO secret: ${s.what} — ${s.where} [scope: ${s.scope}]`,
  );
}
