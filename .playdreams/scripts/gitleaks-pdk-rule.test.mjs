// The pre-commit gitleaks scan must know the PlayDreams key shape (pdk_ + 43 base62), on top of
// gitleaks' default rules. Keys are built at runtime so this file never carries one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const read = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");

function rules(toml) {
  return toml
    .split(/^\[\[rules\]\]\s*$/m)
    .slice(1)
    .map((body) => {
      const id = body.match(/^id\s*=\s*"([^"]+)"/m)?.[1];
      const regex = body.match(/^regex\s*=\s*'''(.+?)'''/m)?.[1];
      return { id, regex };
    });
}

test("the secret scanner config has a pdk_ rule", () => {
  const toml = read(".gitleaks.toml");
  assert.match(toml, /^\[extend\]\s*$[\s\S]*?^useDefault\s*=\s*true\s*$/m);
  const rule = rules(toml).find((r) => r.id === "playdreams-key");
  assert.ok(rule, 'a [[rules]] entry with id = "playdreams-key"');
  assert.equal(rule.regex, "pdk_[0-9A-Za-z]{43}");
  const re = new RegExp(rule.regex);
  const key = ["pdk", "_", "aB3".repeat(14), "Z"].join("");
  assert.ok(re.test(key), "matches a generated-shaped key");
  assert.ok(!re.test(["pdk", "short"].join("_")), "does not match pdk_short");
  assert.match(read(".githooks/pre-commit"), /--config/);
});
