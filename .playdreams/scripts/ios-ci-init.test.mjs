import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SDK_FLOOR,
  fillTemplate,
  godotVersionFrom,
  parseArgs,
  resolveValues,
  SECRETS,
  secretCommands,
  TEMPLATE_REL,
  WORKFLOW_REL,
} from "./ios-ci-init.mjs";

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TEMPLATE = readFileSync(path.join(HARNESS, TEMPLATE_REL), "utf8");

const PRESETS = `[preset.0]

name="iOS"
platform="iOS"

[preset.0.options]

application/bundle_identifier="dev.studio.game"
application/name="Example Puzzle"
application/export_project_only=true
icons/app_store_1024x1024="res://art/icon.png"
`;
const PROJECT_GODOT =
  'config/features=PackedStringArray("4.7", "Forward Plus")\nconfig/name="Example Puzzle"\n';

const scaffold = (over = {}) => {
  const r = resolveValues({
    presetsText: PRESETS,
    projectGodotText: PROJECT_GODOT,
    gameDir: "Game",
    godotVersion: "4.7.2",
    ...over,
  });
  assert.equal(r.ok, true, r.reason);
  return { resolved: r, yaml: fillTemplate(TEMPLATE, r.values) };
};

// ── argument surface ─────────────────────────────────────────────────────────

test("parseArgs defaults the SDK floor and refuses unknown flags and bad values", () => {
  assert.equal(parseArgs([]).sdkFloor, DEFAULT_SDK_FLOOR);
  assert.equal(parseArgs(["--force", "--dry-run"]).force, true);
  assert.throws(() => parseArgs(["--p12", "x"]), /unknown argument "--p12"/);
  assert.throws(
    () => parseArgs(["--sdk-floor", "later"]),
    /--sdk-floor must be a positive integer/,
  );
});

// ── version pinning ──────────────────────────────────────────────────────────

test("godotVersionFrom NEVER assumes a patch version — it refuses and names the flag", () => {
  const r = godotVersionFrom(PROJECT_GODOT, "4.7");
  assert.equal(r.ok, false);
  assert.match(r.reason, /no patch version/);
  assert.match(r.reason, /--godot-version 4\.7\.x/);
});

test("godotVersionFrom takes a full version from the override, then config, then project.godot", () => {
  assert.deepEqual(godotVersionFrom(PROJECT_GODOT, "4.6.2", "4.7.1"), {
    ok: true,
    version: "4.7.1",
    release: "stable",
    source: "--godot-version",
  });
  assert.equal(godotVersionFrom(PROJECT_GODOT, "4.6.2").version, "4.6.2");
  assert.equal(godotVersionFrom('config/features=PackedStringArray("4.7.1")').version, "4.7.1");
  assert.equal(godotVersionFrom(PROJECT_GODOT, null, "4.7.0-rc1").release, "rc1");
  assert.match(
    godotVersionFrom(PROJECT_GODOT, null, "4.7").reason,
    /not <major>\.<minor>\.<patch>/,
  );
});

// ── template filling ─────────────────────────────────────────────────────────

test("fillTemplate refuses to emit a workflow with an unfilled placeholder", () => {
  assert.throws(
    () => fillTemplate("a @@ONE@@ b @@TWO@@", { ONE: "x" }),
    /placeholder\(s\) with no value: TWO/,
  );
  assert.equal(fillTemplate("a @@ONE@@", { ONE: "x" }), "a x");
});

test("the placeholder syntax cannot collide with a GitHub Actions expression", () => {
  assert.equal(
    TEMPLATE.includes("{{"),
    TEMPLATE.includes("${{"),
    "every {{ in the template belongs to a ${{ }} expression",
  );
  assert.equal(fillTemplate("${{ secrets.X }} @@Y@@", { Y: "1" }), "${{ secrets.X }} 1");
});

test("resolveValues reads the bundle id, preset and scheme out of committed project source", () => {
  const { resolved } = scaffold();
  assert.equal(resolved.values.APPLE_APP_BUNDLE_ID, "dev.studio.game");
  assert.equal(resolved.values.IOS_PRESET, "iOS");
  assert.equal(resolved.product, "Example Puzzle");
  assert.equal(resolved.values.GODOT_VERSION, "4.7.2");
});

test("resolveValues refuses, with a reason, rather than emitting an unrunnable workflow", () => {
  assert.match(
    resolveValues({
      presetsText: "",
      projectGodotText: PROJECT_GODOT,
      gameDir: ".",
      godotVersion: "4.7.2",
    }).reason,
    /no export preset declares platform="iOS"/,
  );
  const noBundle = resolveValues({
    presetsText: PRESETS.replace(
      'application/bundle_identifier="dev.studio.game"',
      'application/bundle_identifier=""',
    ),
    projectGodotText: PROJECT_GODOT,
    gameDir: ".",
    godotVersion: "4.7.2",
  });
  assert.match(noBundle.reason, /no application\/bundle_identifier/);
});

// ── gameDir is resolved, not hardcoded ───────────────────────────────────────

test("no `Game/` literal survives when the project uses a different gameDir", () => {
  const { yaml } = scaffold({ gameDir: "src/engine" });
  assert.match(yaml, /GAME_DIR: "src\/engine"/);
  // The only `Game` allowed anywhere is inside GAME_DIR / GITHUB_* variable names.
  for (const line of yaml.split("\n")) {
    if (!/\bGame\b/.test(line)) continue;
    assert.match(
      line,
      /GAME_DIR|GITHUB_|game-design|\$\{GAME_DIR\}/,
      `unexpected literal "Game" in: ${line.trim()}`,
    );
  }
});

test("the default `.` gameDir scaffolds too — a repo-root Godot project is the legacy layout", () => {
  const { yaml } = scaffold({ gameDir: "." });
  assert.match(yaml, /GAME_DIR: "\."/);
});

// ── the credential boundary, asserted on the EMITTED file ────────────────────

test("the emitted workflow contains no credential material of any kind", () => {
  const { yaml } = scaffold();
  assert.equal(/-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)/.test(yaml), false, "no PEM block");
  assert.equal(
    /\.(p8|p12|cer)\b(?![a-z])/.test(
      yaml.replace(/\$\{?\{?\s*secrets\.[A-Z0-9_]+\s*\}?\}?/g, ""),
    ) && /AuthKey_[A-Z0-9]{6,}/.test(yaml),
    false,
    "no literal key id in a filename",
  );
  // No long opaque blob that could be a pasted base64 secret.
  assert.equal(/[A-Za-z0-9+/]{120,}={0,2}/.test(yaml), false, "no base64-looking blob");
  // Every secret is referenced ONLY through the secrets context.
  for (const s of SECRETS) {
    const uses = [...yaml.matchAll(new RegExp(s.name, "g"))].length;
    const viaContext = [...yaml.matchAll(new RegExp(`secrets\\.${s.name}`, "g"))].length;
    const viaEnvRead = [...yaml.matchAll(new RegExp(`\\$(\\{)?${s.name}`, "g"))].length;
    const declared = [...yaml.matchAll(new RegExp(`^\\s+${s.name}:`, "gm"))].length;
    assert.equal(
      uses,
      viaContext + viaEnvRead + declared,
      `${s.name} appears somewhere other than a secrets read`,
    );
    assert.ok(viaContext > 0, `${s.name} is never read from the secrets context`);
  }
});

test("signing material decodes to RUNNER_TEMP, never into the checkout", () => {
  const { yaml } = scaffold();
  for (const m of yaml.matchAll(/base64 --decode > "([^"]+)"/g)) {
    assert.match(
      m[1],
      /^\$(RUNNER_TEMP|HOME|\{RUNNER_TEMP\}|\{HOME\})/,
      `decode target escapes the runner temp/home: ${m[1]}`,
    );
    assert.equal(m[1].includes("github.workspace"), false);
  }
  assert.equal(yaml.includes('base64 --decode > "$RUNNER_TEMP/ios-signing/dist.p12"'), true);
});

test("cleanup is unconditional AND ordered before any artifact upload", () => {
  const { yaml } = scaffold();
  const cleanup = yaml.indexOf("Clean up signing material");
  const cleanupAlways = yaml.slice(cleanup - 400, cleanup + 200);
  assert.match(cleanupAlways, /if: always\(\)/);
  const upload = yaml.indexOf("upload-artifact");
  assert.ok(
    upload > cleanup,
    "a log upload must not be able to run before the private key is gone",
  );
  assert.match(
    yaml.slice(upload - 300, upload),
    /if: failure\(\)/,
    "logs are retained only on failure",
  );
});

test("the .ipa is never retained as a workflow artifact", () => {
  const { yaml } = scaffold();
  const uploadBlock = yaml.slice(yaml.indexOf("upload-artifact"));
  assert.equal(/\.ipa/.test(uploadBlock), false, "the upload step must not name the signed binary");
});

// ── the verification posture the workflow must carry ─────────────────────────

test("Tier 0 runs BEFORE the upload, and the upload is not reachable around it", () => {
  const { yaml } = scaffold();
  const verify = yaml.indexOf("verify-ipa.mjs \\");
  const upload = yaml.indexOf("altool --upload-app");
  assert.ok(verify > 0 && upload > verify, "verify-ipa must gate the upload, not follow it");
  // Neither step may be made optional by a continue-on-error.
  assert.equal(yaml.includes("continue-on-error"), false);
});

test("the workflow says plainly that the build is NOT verified on device", () => {
  const { yaml } = scaffold();
  assert.match(yaml, /NOT verified on device/);
  assert.match(yaml, /no iOS Tier 1/);
  // The artifact hash is published, so a later on-device observation can be bound to these bytes.
  assert.match(yaml, /shasum -a 256/);
});

test("the CI job stays internal-only; external TestFlight goes through store-testflight.mjs", () => {
  const { yaml } = scaffold();
  assert.equal(/distribute_external|external_testers/.test(yaml), false);
  assert.match(yaml, /This job stays INTERNAL-ONLY/);
  assert.match(yaml, /release\.ios\.testflightExternal: true/);
  assert.match(yaml, /store-testflight\.mjs --external/);
  assert.match(yaml, /App Store submission stays manual/);
});

// ── operator instructions ────────────────────────────────────────────────────

test("secretCommands prints names and provenance only — never a value or a read", () => {
  const lines = secretCommands();
  assert.equal(lines.length, SECRETS.length);
  for (const l of lines) {
    assert.match(
      l,
      /^gh secret set [A-Z0-9_]+( --org <your-org> --visibility selected --repos <this-repo>)?\s+#/,
    );
    assert.equal(
      /--body|-b |=/.test(l.split("#")[0]),
      false,
      "no command shape that would carry a value",
    );
  }
  assert.match(lines.join("\n"), /FULL-ACCOUNT credential|full-account/i);
});

test("the workflow lands at the fixed path GitHub reads, and nowhere else", () => {
  assert.equal(WORKFLOW_REL, ".github/workflows/ios-testflight.yml");
});

test("secrets use canonical names; team-wide ones are ORG secrets, per-app ones REPO secrets", () => {
  const levels = Object.fromEntries(SECRETS.map((s) => [s.name, s.level]));
  assert.deepEqual(levels, {
    APPLE_TEAM_ID: "org",
    IOS_DIST_P12_BASE64: "org",
    IOS_DIST_P12_PASSWORD: "org",
    IOS_PROFILE_BASE64: "repo",
    APPLE_ASC_KEY_ID: "org",
    APPLE_ASC_ISSUER_ID: "org",
    APPLE_ASC_KEY_P8_BASE64: "org",
  });
  const cmds = secretCommands();
  assert.ok(
    cmds.some((c) =>
      /^gh secret set APPLE_ASC_KEY_ID --org <your-org> --visibility selected --repos <this-repo>/.test(
        c,
      ),
    ),
  );
  assert.ok(cmds.some((c) => /^gh secret set IOS_PROFILE_BASE64 +#/.test(c)));
});

test("the template reads the canonical secret OR the deprecated one, warns on the old name, and uses APPLE_APP_BUNDLE_ID", () => {
  for (const n of ["KEY_ID", "ISSUER_ID", "KEY_P8_BASE64"])
    assert.ok(
      TEMPLATE.includes(`APPLE_ASC_${n}: \${{ secrets.APPLE_ASC_${n} || secrets.ASC_${n} }}`),
      n,
    );
  assert.match(TEMPLATE, /LEGACY_ASC_NAMES/);
  assert.match(TEMPLATE, /::warning::/);
  assert.doesNotMatch(TEMPLATE, /IOS_BUNDLE_ID/);
  assert.match(TEMPLATE, /APPLE_APP_BUNDLE_ID: "@@APPLE_APP_BUNDLE_ID@@"/);
});
