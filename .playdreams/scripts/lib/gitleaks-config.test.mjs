// @policy-test skip: ^(install\(\)|scanner:)
// The committed install-base manifest (paths -> sha256) must not trip gitleaks' generic-api-key,
// while its stock-byte blobs and a real pdk_ key elsewhere are still caught. Keys and hashes are
// built at runtime so this file never carries one.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { copyDecision, install } from "../install-into.mjs";
import {
  FIGMA_PAYLOAD_PATH_ENTRY,
  GITLEAKS_REL,
  gitleaksWithInstallBaseAllowlist,
  hasFigmaFileKeyAllowlist,
  hasInstallBaseAllowlist,
  INSTALL_BASE_ALLOW_ENTRY,
  INSTALL_BASE_ALLOW_REGEX,
} from "./gitleaks-config.mjs";
import { smallSource } from "./prepared-project-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const HARNESS_TOML = readFileSync(join(REPO_ROOT, GITLEAKS_REL), "utf8");
const MANIFEST = JSON.parse(readFileSync(join(REPO_ROOT, ".playdreams/template-manifest.json")));

test("the allowlist regex names the install-base manifest and nothing beside it", () => {
  const re = new RegExp(INSTALL_BASE_ALLOW_REGEX);
  for (const p of [
    ".playdreams/install-base/manifest.json",
    "C:/x/proj/.playdreams/install-base/manifest.json",
    "C:\\x\\proj\\.playdreams\\install-base\\manifest.json",
  ])
    assert.ok(re.test(p), `matches ${p}`);
  for (const p of [
    ".playdreams/install-base/blobs/abc",
    ".playdreams/install-base/manifest.json.bak",
    ".playdreams/install-base/xmanifest.json",
    ".playdreams/install-base/",
    "src/manifest.json",
  ])
    assert.ok(!re.test(p), `does not match ${p}`);
});

test("the shipped config keeps the default rules, the pdk_ rule, and allowlists only its paths", () => {
  assert.match(HARNESS_TOML, /^\[extend\]\s*$[\s\S]*?^useDefault\s*=\s*true\s*$/m);
  assert.match(HARNESS_TOML, /^id\s*=\s*"playdreams-key"\s*$/m);
  assert.ok(hasInstallBaseAllowlist(HARNESS_TOML));
  assert.doesNotMatch(HARNESS_TOML, /^\s*\[allowlist\]/m, "no deprecated [allowlist] table");
  const pathEntries = [...HARNESS_TOML.matchAll(/^paths\s*=\s*\[(.*)\]\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(
    pathEntries,
    [INSTALL_BASE_ALLOW_ENTRY, FIGMA_PAYLOAD_PATH_ENTRY],
    "exactly the install-base manifest and the Figma payloads",
  );
  assert.ok(hasFigmaFileKeyAllowlist(HARNESS_TOML));
  assert.match(HARNESS_TOML, /^targetRules = \["generic-api-key"\]$/m, "rule-scoped");
  assert.match(HARNESS_TOML, /^condition = "AND"$/m, "needs path AND fileKey match");
});

test("projects receive the config: managed, and merged rather than copied", () => {
  assert.ok(MANIFEST.managed.files.includes(GITLEAKS_REL), "listed in managed.files");
  for (const opts of [{}, { targetExists: true }, { targetExists: true, force: true }])
    assert.equal(copyDecision(GITLEAKS_REL, opts), "gitleaks");
});

// One real install: the merge path. Absent-file and idempotency are the pure
// merge's, tested below.
test("install(): merges the allowlist into the project's own config, keeping its rules", () => {
  const own = '[extend]\nuseDefault = true\n\n[[rules]]\nid = "mine"\n';
  const tmp = makeTempDir("pd-gitleaks-install-");
  try {
    writeFileSync(join(tmp, GITLEAKS_REL), own);
    const report = install({
      sourceRoot: smallSource(),
      targetRoot: tmp,
      includeCodeTemplates: false,
    });
    const out = readFileSync(join(tmp, GITLEAKS_REL), "utf8");
    assert.equal(report.gitleaksMerged, true);
    assert.ok(out.startsWith(own), "the project's own rules survive");
    assert.ok(hasInstallBaseAllowlist(out));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("merge: absent or blank -> the harness config verbatim", () => {
  assert.equal(gitleaksWithInstallBaseAllowlist(null, HARNESS_TOML), HARNESS_TOML);
  assert.equal(gitleaksWithInstallBaseAllowlist("  \n", HARNESS_TOML), HARNESS_TOML);
});

test("merge: a project config keeps every line and gains one [[allowlists]] block, idempotently", () => {
  const own = "[extend]\nuseDefault = true\n\n[[rules]]\nid = \"mine\"\nregex = '''x'''";
  const merged = gitleaksWithInstallBaseAllowlist(own, HARNESS_TOML);
  assert.ok(merged.startsWith(`${own}\n`), "project lines untouched");
  assert.match(merged, /\[\[allowlists\]\][\s\S]*paths = \[/);
  assert.ok(hasFigmaFileKeyAllowlist(merged), "the Figma fileKey block is merged too");
  assert.equal(gitleaksWithInstallBaseAllowlist(merged, HARNESS_TOML), merged);
  const crlf = gitleaksWithInstallBaseAllowlist(own.replaceAll("\n", "\r\n"), HARNESS_TOML);
  assert.doesNotMatch(crlf.replaceAll("\r\n", ""), /\n/, "keeps CRLF line endings");
});

test("merge: a legacy [allowlist] table gets the path added to it (gitleaks rejects mixing)", () => {
  const withPaths =
    "[allowlist]\ndescription = \"own\"\npaths = ['''a\\.txt''']\n\n[[rules]]\nid = \"r\"\n";
  const a = gitleaksWithInstallBaseAllowlist(withPaths, HARNESS_TOML);
  assert.doesNotMatch(a, /\[\[allowlists\]\]/);
  assert.match(
    a,
    new RegExp(`paths = \\[${reEscape(INSTALL_BASE_ALLOW_ENTRY)}, '''a\\\\\\.txt'''\\]`),
  );
  const noPaths = '[allowlist]\ndescription = "own"\n';
  const b = gitleaksWithInstallBaseAllowlist(noPaths, HARNESS_TOML);
  assert.equal(b, `[allowlist]\npaths = [${INSTALL_BASE_ALLOW_ENTRY}]\ndescription = "own"\n`);
  assert.equal(gitleaksWithInstallBaseAllowlist(b, HARNESS_TOML), b);
});

function reEscape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// --- the real scanner, through the repo's own pre-commit wrapper ---------------------------------

function findGitleaks() {
  for (const bin of ["gitleaks", process.env.GITLEAKS_BIN].filter(Boolean)) {
    const r = spawnSync(bin, ["version"], { windowsHide: true, encoding: "utf8" });
    if (r.status === 0) return bin;
  }
  return null;
}
const GITLEAKS = findGitleaks();
const BASH = spawnSync("bash", ["-c", "exit 0"], { windowsHide: true }).status === 0;
const skip = !GITLEAKS
  ? "gitleaks not found on PATH or GITLEAKS_BIN — the scanner check cannot run"
  : !BASH
    ? "bash not found — the .githooks/pre-commit wrapper cannot run"
    : false;

function fixtureManifest() {
  const h = (s) => createHash("sha256").update(s).digest("hex");
  const paths = ["pd-key.mjs", "lib/api-client.mjs", "auth-token.mjs", "pd-auth.mjs"].map(
    (p) => `.playdreams/scripts/${p}`,
  );
  const files = Object.fromEntries(paths.map((p) => [p, h(p)]));
  return `${JSON.stringify({ schema: 1, version: "1.186.1", commit: null, files }, null, 2)}\n`;
}

function scanStaged(config, stage) {
  const dir = makeTempDir("pd-gitleaks-");
  try {
    const git = (...a) => execFileSync("git", a, { windowsHide: true, cwd: dir, stdio: "pipe" });
    git("init", "-q");
    writeFileSync(join(dir, GITLEAKS_REL), config);
    for (const [rel, text] of Object.entries(stage)) {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    git("add", "--", ...Object.keys(stage));
    const hook = join(REPO_ROOT, ".githooks", "pre-commit").replaceAll("\\", "/");
    const env = { ...process.env, GITLEAKS_BIN: process.env.GITLEAKS_BIN || GITLEAKS };
    return spawnSync("bash", [hook], { windowsHide: true, cwd: dir, env, encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const fakePdk = () => ["pdk", "_", [...randomBytes(43)].map((b) => B62[b % 62]).join("")].join("");

const MANIFEST_REL = ".playdreams/install-base/manifest.json";
const BLOB_REL = ".playdreams/install-base/blobs/0123abcd";

test("scanner: the shipped config passes the manifest but still scans blobs and pdk_", {
  skip,
}, () => {
  const m = fixtureManifest();
  const pass = scanStaged(HARNESS_TOML, { [MANIFEST_REL]: m });
  assert.equal(pass.status, 0, `manifest must pass:\n${pass.stdout}${pass.stderr}`);
  const blob = scanStaged(HARNESS_TOML, { [MANIFEST_REL]: m, [BLOB_REL]: m });
  assert.notEqual(blob.status, 0, "the same bytes under install-base/blobs are still flagged");
  assert.match(blob.stdout + blob.stderr, /generic-api-key/);
  const key = scanStaged(HARNESS_TOML, {
    [MANIFEST_REL]: m,
    "src/config.js": `export const token = "${fakePdk()}";\n`,
  });
  assert.notEqual(key.status, 0, "a pdk_ key elsewhere is caught");
  assert.match(key.stdout + key.stderr, /playdreams-key/);
});

test("scanner: a merged project config (legacy table or not) loads and passes the manifest", {
  skip,
}, () => {
  const m = fixtureManifest();
  for (const own of ["[extend]\nuseDefault = true\n", "[allowlist]\npaths = ['''a\\.txt''']\n"]) {
    const merged = gitleaksWithInstallBaseAllowlist(own, HARNESS_TOML);
    const r = scanStaged(merged, { [MANIFEST_REL]: m });
    assert.equal(
      r.status,
      0,
      `merged config must load and pass:\n${merged}\n${r.stdout}${r.stderr}`,
    );
  }
});

test("merge: a config that already has the install-base block gains the Figma block once", () => {
  const own = `[extend]\nuseDefault = true\n\n[[allowlists]]\npaths = [${INSTALL_BASE_ALLOW_ENTRY}]\n`;
  const merged = gitleaksWithInstallBaseAllowlist(own, HARNESS_TOML);
  assert.ok(merged.startsWith(own), "project lines untouched");
  assert.ok(hasFigmaFileKeyAllowlist(merged));
  assert.equal(gitleaksWithInstallBaseAllowlist(merged, HARNESS_TOML), merged, "idempotent");
});

const FIGMA_REL = ".playdreams/var/figma/theme-cozy-export.payload.json";
// generic-api-key skips a value with no digit, a stopword, or entropy under 3.5, so a fully random
// key went unflagged in ~4% of runs. Distinct letters alternating with digits rule out all three
// (entropy ~4.4) while staying random per run: 0 misses in 300 against gitleaks 8.30.1.
const shuffled = (s) => {
  const a = [...s];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const fakeFileKey = () => {
  const [letters, digits] = [shuffled(B62.slice(0, 52)), shuffled(B62.slice(52))];
  return Array.from({ length: 11 }, (_, i) => letters[i] + digits[i % 10]).join("");
};

test("scanner: a Figma fileKey passes only in a payload file; other keys there are still caught", {
  skip,
}, () => {
  const key = fakeFileKey();
  const pretty = `{\n  "fileKey": "${key}",\n  "nodeId": "1:2"\n}\n`;
  const pass = scanStaged(HARNESS_TOML, { [FIGMA_REL]: pretty });
  assert.equal(pass.status, 0, `fileKey in a payload must pass:\n${pass.stdout}${pass.stderr}`);
  const elsewhere = scanStaged(HARNESS_TOML, { "src/figma.json": pretty });
  assert.notEqual(elsewhere.status, 0, "the same fileKey outside var/figma payloads is flagged");
  const other = `{"fileKey":"${key}","api_key":"${fakeFileKey()}"}\n`;
  const mixed = scanStaged(HARNESS_TOML, { [FIGMA_REL]: other });
  assert.notEqual(mixed.status, 0, "an api_key inside a payload is still flagged");
});
