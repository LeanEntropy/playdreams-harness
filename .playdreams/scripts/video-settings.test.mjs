// video.wanProvider in .playdreams/config.json: read, written without touching other keys, refused
// when invalid; the take default follows it; the modal shows keyless Wan hosts as "(no token)".
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { initialModel, renderGenerateModal } from "./sprite-studio-assets/picker-generate.js";
import { renderVideoSection } from "./sprite-studio-assets/settings-video.js";
import { chooseModel } from "./sprite-studio-take-plan.mjs";
import {
  describeVideoSettings,
  readWanProviderSetting,
  writeWanProviderSetting,
} from "./video-settings.mjs";

function repo(config) {
  const root = makeTempDir("video-settings-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  if (config) writeFileSync(join(root, ".playdreams/config.json"), config);
  return root;
}

test("the setting is written alone, keeping every other key, and read back", () => {
  const root = repo('{\n    "engine": "godot",\n    "costLedger": { "perRunUsd": 3 }\n}\n');
  assert.equal(readWanProviderSetting(root), null);
  writeWanProviderSetting(root, "dashscope");
  const text = readFileSync(join(root, ".playdreams/config.json"), "utf8");
  const cfg = JSON.parse(text);
  assert.equal(cfg.video.wanProvider, "dashscope");
  assert.equal(cfg.engine, "godot");
  assert.equal(cfg.costLedger.perRunUsd, 3);
  assert.match(text, /\n {4}"engine"/, "indent kept");
  assert.equal(readWanProviderSetting(root), "dashscope");
  writeWanProviderSetting(root, null);
  assert.equal(readWanProviderSetting(root), null);
  assert.throws(
    () => writeWanProviderSetting(root, "fal"),
    (e) => e.code === "BAD_VALUE",
  );
});

test("the take default is Wan 2.2 on the resolved host; an explicit provider overrides", () => {
  const root = repo('{ "video": { "wanProvider": "dashscope" } }');
  const both = { repoRoot: root, cfg: { secretsPresent: { runcomfy: true, dashscope: true } } };
  assert.equal(chooseModel(both, {}), "wan2.2-i2v-plus");
  assert.equal(chooseModel(both, { provider: "runcomfy" }), "wan-ai/wan-2-2/image-to-video");
  const onlyRc = { repoRoot: root, cfg: { secretsPresent: { runcomfy: true } } };
  assert.equal(chooseModel(onlyRc, {}), "wan-ai/wan-2-2/image-to-video");
  assert.equal(
    chooseModel(both, { model: "veo-3.1-fast-generate-preview" }),
    "veo-3.1-fast-generate-preview",
  );
  assert.throws(
    () => chooseModel(both, { provider: "fal" }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("Settings shows the host in use and greys a keyless one; no key at all gets one hint", () => {
  const root = repo(null);
  const html = renderVideoSection(describeVideoSettings(root, { dashscope: true }), true);
  assert.match(html, /on <b>Alibaba Cloud<\/b> \(the only provider with a key\)/);
  assert.match(html, /RunComfy \(no token\)/);
  assert.match(html, /title="Set RUNCOMFY_TOKEN in \.env to use this provider"/);
  const none = renderVideoSection(describeVideoSettings(root, {}), false);
  assert.match(none, /No video provider key is set yet/);
});

test("the Generate modal lists keyless models disabled with (no token) and opens on the default", () => {
  const mode = { durationSec: 5, resolution: "480p", aspectRatio: "source", usd: 0.13 };
  const models = [
    {
      id: "wan-ai/wan-2-2/image-to-video",
      label: "Wan 2.2 (RunComfy)",
      keyEnv: "RUNCOMFY_TOKEN",
      keyPresent: false,
      isDefault: false,
      modes: [mode],
    },
    {
      id: "wan2.2-i2v-plus",
      label: "Wan 2.2 (Alibaba Cloud)",
      keyEnv: "DASHSCOPE_API_KEY",
      keyPresent: true,
      isDefault: true,
      modes: [mode],
    },
  ];
  assert.equal(initialModel(models).id, "wan2.2-i2v-plus");
  const html = renderGenerateModal({ models });
  assert.match(
    html,
    /<option value="wan-ai\/wan-2-2\/image-to-video" class="gen-nokey" disabled title="Set RUNCOMFY_TOKEN in \.env to use this model">Wan 2\.2 \(RunComfy\) \(no token\)<\/option>/,
  );
  assert.match(html, /<option value="wan2\.2-i2v-plus" selected>/);
  assert.doesNotMatch(html, /not set in|gen-hint/);
});
