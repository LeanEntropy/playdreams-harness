import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { signInBannerLine } from "./pd-key-banner.mjs";
import { keyIdOf } from "./pd-key-file.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const KEY = ["pdk", "A".repeat(43)].join("_");
const OTHER = ["pdk", "B".repeat(43)].join("_");

function ctx() {
  const home = makeTempDir("pdkey-banner-");
  const root = join(home, "proj");
  mkdirSync(root, { recursive: true });
  return { root, keyFile: join(home, "pd-key.json") };
}
const put = (keyFile, data) => writeFileSync(keyFile, JSON.stringify(data));

test("no key anywhere: silent (the trial starts on the first hosted call)", () => {
  const { root, keyFile } = ctx();
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
});

test("a trial key, active or ended, never gets a banner line", () => {
  const { root, keyFile } = ctx();
  put(keyFile, { key: KEY, kind: "trial", expires_at: "2099-01-01T00:00:00.000Z" });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
  put(keyFile, { key: KEY, kind: "trial", expires_at: "2000-01-01T00:00:00.000Z" });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
  put(keyFile, { no_trial: true });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
});

test("a working key in the OS env or the key file: silent", () => {
  const { root, keyFile } = ctx();
  assert.equal(signInBannerLine(root, { env: { PLAYDREAMS_MCP_TOKEN: KEY }, keyFile }), "");
  put(keyFile, { key: KEY });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
});

test("a refused key in use: one sign-in-again line naming the reason", () => {
  const { root, keyFile } = ctx();
  for (const reason of ["rotated", "unknown-key", "revoked"]) {
    put(keyFile, { key: KEY, refused: { reason, key_id: keyIdOf(KEY) } });
    const line = signInBannerLine(root, { env: {}, keyFile });
    assert.match(line, new RegExp(`^\\[sign-in\\] PlayDreams refused your key \\(${reason}\\)`));
    assert.match(line, /Google or GitHub: the Keys page or say 'sign me in'\.$/);
    assert.doesNotMatch(line, /trial|REQUIRED|github-username/i);
  }
});

test("a refusal for another key, or an unlisted reason: silent", () => {
  const { root, keyFile } = ctx();
  put(keyFile, { key: OTHER, refused: { reason: "rotated", key_id: keyIdOf(KEY) } });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
  put(keyFile, { key: KEY, refused: { reason: "trial-ended", key_id: keyIdOf(KEY) } });
  assert.equal(signInBannerLine(root, { env: {}, keyFile }), "");
});
