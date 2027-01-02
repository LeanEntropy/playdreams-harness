// @policy-test
// THE gitleaks-allow MARKER IS A REVIEWED EXCEPTION, AND THIS LIST IS THE COMPLETE SET.
// security-guardrails.md said only the redaction fixture may carry it, on the day telemetry-sync.mjs
// already did (the baked write-only ingest key) — a doc rule false the day it shipped. The rule is
// now this allowlist: a new carrier is a failing test and a reviewed diff, never a quiet way past
// the scanner. THE TOKEN IS BUILT FROM PARTS so this file does not report itself.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const MARKER = `${"gitleaks"}:${"allow"}`;

// Every file allowed to carry the marker, with why. Additions are a reviewed diff here.
export const ALLOWED_CARRIERS = {
  ".playdreams/scripts/lib/redact-secrets.test.mjs":
    "the redaction fixture: a fabricated credential the test must CONTAIN to prove it redacts",
  ".playdreams/scripts/telemetry-sync.mjs":
    "the baked, public, write-only telemetry ingest key (an abuse gate, not a secret)",
};
// The doc that states the rule names the marker to explain it; the gitignored var/ tree holds
// runtime logs (an insight text can quote the marker) and is never committed.
const EXEMPT_PATHS = new Set([".playdreams/agent-extensions/security-guardrails.md"]);
const SKIP_DIRS = new Set(["node_modules", "_bmad", "var", "dist"]);

function carriers(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) carriers(p, out);
      continue;
    }
    let src;
    try {
      src = readFileSync(p, "utf8");
    } catch {
      continue;
    }
    if (src.includes(MARKER)) out.push(relative(REPO_ROOT, p).replaceAll("\\", "/"));
  }
  return out;
}

test("gitleaks-allow: the carriers under .playdreams/ are exactly the allowlisted set", () => {
  const found = carriers(join(REPO_ROOT, ".playdreams"))
    .filter((p) => !EXEMPT_PATHS.has(p))
    .sort();
  const expected = Object.keys(ALLOWED_CARRIERS).sort();
  assert.deepEqual(
    found,
    expected,
    `the ${MARKER} marker is a reviewed exception, not a way to quiet the scanner. ` +
      "A new carrier needs an entry (with its reason) in ALLOWED_CARRIERS; a removed one is pruned here.",
  );
});

test("gitleaks-allow: every allowlisted carrier exists, carries the marker, and has a reason", () => {
  for (const [p, reason] of Object.entries(ALLOWED_CARRIERS)) {
    assert.ok(reason.length > 20, `${p}: the reason is the review — write one`);
    assert.ok(
      readFileSync(join(REPO_ROOT, p), "utf8").includes(MARKER),
      `${p}: no longer carries the marker — prune it`,
    );
  }
});
