// Offline updater fixtures. Only a throwaway public key and envelope leave memory.
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { isExcludedPath } from "../install-into.mjs";
import { signDoc } from "./compat-sign.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { buildManifestDoc, releaseFiles } from "./update-release.mjs";

const template = ".playdreams/template-manifest.json";
const pins = ".playdreams/update-keys.json";
const envelope = ".playdreams/release-manifest.json";

function signed(doc) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = "fixture";
  const key = { keyId, alg: "ed25519", publicKey: publicKey.export({ format: "jwk" }).x };
  return {
    keys: JSON.stringify({ format: "pd-update-keys/1", keys: [key] }),
    manifest: JSON.stringify(signDoc(doc, { keyId, privateKey })),
  };
}

export function signFakeSource(files, source = "SRC") {
  const prefix = source + "/";
  const names = Object.keys(files)
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length));
  const { templateVersion: version } = JSON.parse(files[prefix + template]);
  const fake = { readFileSync: (p) => files[p.replaceAll("\\", "/")] };
  const stamp = "proj/.playdreams/update-source.json";
  files[stamp] ??= JSON.stringify({ distribution: "codex-dev" });
  files[prefix + ".playdreams/update-source.json"] ??= files[stamp];
  const { distribution } = JSON.parse(files[stamp]);
  const { keys, manifest } = signed(
    buildManifestDoc(source, { files: names, version, distribution, fs: fake }),
  );
  files["proj/" + pins] = keys;
  files[prefix + envelope] = manifest;
}

// Give end-to-end tests a signed copy without ever signing in the checkout.
export function signedTestSource(root, project) {
  const source = makeTempDir("signed-test-source-");
  const files = releaseFiles(root, { isExcludedPath });
  for (const rel of files) {
    fs.mkdirSync(dirname(join(source, rel)), { recursive: true });
    fs.copyFileSync(join(root, rel), join(source, rel));
  }
  const { templateVersion: version } = JSON.parse(fs.readFileSync(join(source, template)));
  const { distribution } = JSON.parse(
    fs.readFileSync(join(source, ".playdreams/update-source.json")),
  );
  const { keys, manifest } = signed(buildManifestDoc(source, { files, version, distribution }));
  fs.writeFileSync(join(project, pins), keys);
  fs.writeFileSync(join(source, envelope), manifest);
  return source;
}
