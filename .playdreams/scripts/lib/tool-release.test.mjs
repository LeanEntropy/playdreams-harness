import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { assess } from "../tool-compat.mjs";
import { versionsFromPackument } from "../tool-refresh-jobs.mjs";
import { TOOLS } from "../tool-registry.mjs";
import {
  belowFloor,
  installSpecs,
  isRelease,
  pinRelease,
  releaseDoc,
  releaseTarball,
} from "./tool-release.mjs";

const G = TOOLS.gopeak;
const BYTES = Buffer.from("fake gopeak tarball");
const SHA = createHash("sha256").update(BYTES).digest("hex");
const rel = (v, extra = {}) => ({
  tag_name: `v${v}`,
  draft: false,
  prerelease: false,
  published_at: "2026-11-13T09:58:00Z",
  assets: [
    {
      name: `gopeak-${v}.tgz`,
      digest: `sha256:${SHA}`,
      browser_download_url: `https://github.com/HaD0Yun/Doyunha-Gopeak/releases/download/v${v}/gopeak-${v}.tgz`,
    },
  ],
  ...extra,
});

test("gopeak is release-sourced with the GHSA-v24g-v3px-jxv7 floor at 2.4.1", () => {
  assert.equal(isRelease(G), true);
  assert.deepEqual(G.security, { floor: "2.4.1", advisory: "GHSA-v24g-v3px-jxv7" });
  assert.equal(belowFloor(G, "2.3.8"), true);
  assert.equal(belowFloor(G, "2.4.0"), true);
  assert.equal(belowFloor(G, "2.4.1"), false);
  assert.equal(belowFloor(TOOLS.context7, "0.0.1"), false); // no floor
});

test("install specs: the release tarball URL plus the undeclared ws runtime dep", () => {
  assert.equal(
    releaseTarball(G, "2.4.1"),
    "https://github.com/HaD0Yun/Doyunha-Gopeak/releases/download/v2.4.1/gopeak-2.4.1.tgz",
  );
  assert.deepEqual(installSpecs(G, "2.4.1"), [`gopeak@${releaseTarball(G, "2.4.1")}`, "ws@8.18.3"]);
  assert.deepEqual(installSpecs(TOOLS.context7, "1.2.3"), ["@upstash/context7-mcp@1.2.3"]);
  assert.equal(releaseTarball(TOOLS.context7, "1.2.3"), null);
});

test("releaseDoc drops below-floor, draft, prerelease and digest-less releases", () => {
  const noDigest = rel("2.5.0");
  noDigest.assets[0].digest = null;
  const doc = releaseDoc(G, [
    rel("2.4.1"),
    rel("2.4.0"),
    rel("2.3.9"),
    rel("2.6.0", { prerelease: true }),
    rel("2.7.0", { draft: true }),
    noDigest,
  ]);
  assert.deepEqual(Object.keys(doc.versions), ["2.4.1"]);
  assert.deepEqual(
    versionsFromPackument(doc, "semver").map((v) => v.version),
    ["2.4.1"],
  );
});

test("pinRelease returns the sha512 SRI npm writes, and refuses a digest mismatch", async () => {
  const doc = releaseDoc(G, [rel("2.4.1")]);
  const ok = async () => ({ ok: true, arrayBuffer: async () => BYTES });
  const pin = await pinRelease(doc, "2.4.1", { fetchFn: ok });
  assert.equal(pin.integrity, `sha512-${createHash("sha512").update(BYTES).digest("base64")}`);
  assert.equal(pin.tarball, releaseTarball(G, "2.4.1"));
  const bad = async () => ({ ok: true, arrayBuffer: async () => Buffer.from("tampered") });
  await assert.rejects(pinRelease(doc, "2.4.1", { fetchFn: bad }), /does not match/);
  assert.equal(await pinRelease(doc, "9.9.9", { fetchFn: ok }), null);
});

test("assess flags an installed version below the security floor", () => {
  const r = (version) => ({ id: "gopeak", version });
  const a = assess(r("2.3.8"), { policy: {}, latest: null });
  assert.equal(a.status, "unsupported");
  assert.match(a.reasons.join(), /below the security floor 2\.4\.1 \(GHSA-v24g-v3px-jxv7\)/);
  assert.notEqual(assess(r("2.4.1"), { policy: {}, latest: null }).status, "unsupported");
});
