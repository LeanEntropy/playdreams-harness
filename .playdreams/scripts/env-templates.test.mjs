// The two templates and the key registry agree (v2 Decision 8), and git treats templates as
// committable and real env files as ignored (requirement 8).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SEED_FILES } from "./eject.mjs";
import { HARNESS_GITIGNORE_LINES, SEED_IF_ABSENT } from "./install-into.mjs";
import { ALIASES, classOf, isClientExposed } from "./lib/env-keys.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const ASSIGN = /^\s*(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/gm;
const keysIn = (text) =>
  [...text.matchAll(ASSIGN)].map((m) => ({
    key: m[2],
    active: !m[1],
    value: m[3].replace(/\s+#.*$/, "").trim(),
  }));

test("every publisher-template key is publisher-class, in .env.example, not client-exposed, not an alias", () => {
  const pub = keysIn(read(".env.publisher.example"));
  const example = new Set(keysIn(read(".env.example")).map((k) => k.key));
  assert.ok(pub.length >= 25, `only ${pub.length} keys in the publisher template`);
  for (const { key } of pub) {
    assert.equal(classOf(key), "publisher", key);
    assert.ok(example.has(key), `${key} is missing from .env.example`);
    assert.ok(!isClientExposed(key), key);
    assert.ok(!Object.hasOwn(ALIASES, key), `${key} is a deprecated alias`);
    assert.notEqual(key, "PUBLISHER_ENV_FILE");
  }
});

test("the publisher template sets no value and names no home-directory path", () => {
  const text = read(".env.publisher.example");
  for (const { key, active, value } of keysIn(text))
    if (active) assert.equal(value, "", `${key} must be blank (blank = unset)`);
  assert.doesNotMatch(text, /\/Users\/|\/home\/|\\Users\\|~\//);
});

test("install and eject ship the template; the gitignore block allows *.example templates", () => {
  assert.ok(SEED_IF_ABSENT.has(".env.publisher.example"));
  assert.ok(SEED_FILES.includes(".env.publisher.example"));
  const i = HARNESS_GITIGNORE_LINES.indexOf("!.env.example");
  assert.equal(HARNESS_GITIGNORE_LINES[i + 1], "!.env.*.example");
  assert.ok(read(".gitignore").split(/\r?\n/).includes("!.env.*.example"));
});

test("git: real env files are ignored; templates are not", () => {
  const dir = makeTempDir("env-ignore-");
  const git = (...a) =>
    execFileSync("git", ["-C", dir, ...a], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q");
  writeFileSync(join(dir, ".gitignore"), `${HARNESS_GITIGNORE_LINES.join("\n")}\n`);
  const ignored = (f) => {
    try {
      git("check-ignore", "-q", f);
      return true;
    } catch {
      return false;
    }
  };
  for (const f of [".env", ".env.local", ".env.publisher", ".env.production.local"])
    assert.ok(ignored(f), `${f} must be ignored`);
  for (const f of [".env.example", ".env.publisher.example"])
    assert.ok(!ignored(f), `${f} must be committable`);
});
