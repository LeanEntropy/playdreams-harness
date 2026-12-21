import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commandTouchesSecret,
  decide,
  isSecretPath,
  isTemplateName,
} from "./block-secret-reads.mjs";

// Example templates (and their harness sidecars / backups) carry no secrets and stay readable.
const TEMPLATES = [
  ".env.example",
  ".env.local.example",
  ".env.publisher.example",
  ".env.publisher.example.harness-new",
  ".env.example.harness-new",
  ".env.example.bak",
  ".env.bak.example",
  ".env.sample",
  ".env.dist",
  "config.example",
  "settings.json.example.harness-new",
  "pd-key.json.example",
];
// Real secrets — including their sidecars and backups — stay blocked.
const SECRETS = [
  ".env",
  ".env.local",
  ".env.publisher",
  ".env.publisher.harness-new",
  ".env.production.local",
  ".env.example.local",
  ".env.example.secret",
  ".env.examples",
  ".env.example.bak.bak",
  ".ENV.EXAMPLE",
  ".env.Example",
  "pd-key.json",
  "release.jks",
];

test("isTemplateName: last segment is a template word, optionally + one sidecar suffix", () => {
  for (const n of TEMPLATES) assert.equal(isTemplateName(n), true, n);
  for (const n of ["example", ".env", ".env.example.local", ".env.Example", "x.bak"])
    assert.equal(isTemplateName(n), false, n);
});

test("example templates are readable through Read and Bash", () => {
  for (const n of TEMPLATES) {
    assert.equal(isSecretPath(`proj/${n}`), false, n);
    assert.equal(decide({ tool_name: "Read", tool_input: { file_path: n } }).block, false, n);
    assert.equal(commandTouchesSecret(`cat ${n}`), false, n);
  }
});

test("real secrets and their sidecars stay blocked", () => {
  for (const n of SECRETS) {
    assert.equal(isSecretPath(`proj/${n}`), true, n);
    assert.equal(decide({ tool_name: "Read", tool_input: { file_path: n } }).block, true, n);
    assert.equal(commandTouchesSecret(`cat ${n}`), true, n);
  }
});

test("copying a real secret into a template name is still blocked (the read is the source)", () => {
  assert.equal(commandTouchesSecret("cp .env .env.stolen.example"), true);
  assert.equal(commandTouchesSecret("mv .env.local .env.local.example"), true);
});
