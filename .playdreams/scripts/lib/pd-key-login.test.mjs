// saveKey and logout: what stays in the user key file.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";

test("saveKey writes the key metadata and keeps install_id; logout keeps only the install", async () => {
  const { generatePdKey, readKeyFile, writeKeyFile } = await import("./pd-key-file.mjs");
  const { logout, saveKey } = await import("./pd-key-login.mjs");
  const f = join(makeTempDir("pdkey-save-"), "auth", "pd-key.json");
  const install_id = "0123456789abcdef0123456789abcdef";
  writeKeyFile(f, { install_id, key: generatePdKey(), kind: "trial", expires_at: "x" });
  const key = generatePdKey();
  saveKey(f, { key, key_id: "abcd1234", kind: "device", account: "Ada", provider: "google" }, {});
  const file = readKeyFile(f);
  assert.deepEqual(
    [file.install_id, file.key, file.kind, file.account, file.provider, file.expires_at],
    [install_id, key, "device", "Ada", "google", undefined],
  );
  logout({ keyFile: f });
  assert.deepEqual(readKeyFile(f), { install_id, signout_gen: 1 });
  logout({ keyFile: f });
  assert.equal(readKeyFile(f).signout_gen, 2, "every sign-out raises the generation");
  const g = join(makeTempDir("pdkey-save-"), "auth", "pd-key.json");
  writeKeyFile(g, { key: generatePdKey() });
  logout({ keyFile: g });
  assert.equal(readKeyFile(g), null, "no install id: the file goes");
});
