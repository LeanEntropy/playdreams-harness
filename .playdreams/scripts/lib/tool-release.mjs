// tool-release — npm-installed tools published ONLY as GitHub Release tarballs (registry
// `latest: { source: "github-release", repo, asset }`, e.g. an editor-bridge adapter whose tool left npm). The release
// list is turned into an npm-shaped document, so versionsFromPackument and the release age apply
// unchanged; an exact pin downloads the asset, checks it against the release's own sha256 digest and
// returns the sha512 SRI npm writes to the lock (what checkPinned compares). The install spec is the
// release tarball URL, plus the registry's `extraDeps` (runtime packages a tarball forgets to
// declare). `security.floor` drops every version below the first fixed release from the candidates
// and from a restore, and is one info reason in assess(). No registry import (no cycle).
import { createHash } from "node:crypto";
import { compareParsed, parseVersion } from "../tool-versions.mjs";

export const isRelease = (tool) => tool?.latest?.source === "github-release";
export const RELEASE_HEADERS = { Accept: "application/vnd.github+json" };

/** The GitHub releases API URL for a release-sourced tool, or null. */
export const releasesUrl = (tool) =>
  isRelease(tool) ? `https://api.github.com/repos/${tool.latest.repo}/releases?per_page=50` : null;

const assetName = (tool, version) => tool.latest.asset.replaceAll("{version}", () => version);

/** The release tarball URL for `version` (tag v<version>), or null for a non-release tool. */
export function releaseTarball(tool, version) {
  if (!isRelease(tool) || !version) return null;
  return `https://github.com/${tool.latest.repo}/releases/download/v${version}/${assetName(tool, version)}`;
}

/** True when `version` is below the tool's security floor (no floor, or unreadable → false). */
export function belowFloor(tool, version) {
  const floor = tool?.security?.floor;
  const f = floor && parseVersion(tool.parser, floor);
  const v = version && parseVersion(tool.parser, String(version));
  return !!(f && v && compareParsed(tool.parser, v, f) < 0);
}

/** The npm install arguments for one exact version: the tool's spec, then its extraDeps. */
export function installSpecs(tool, version) {
  const url = releaseTarball(tool, version);
  const extras = Object.entries(tool?.extraDeps ?? {}).map(([p, v]) => `${p}@${v}`);
  return [`${tool.pkg}@${url ?? version}`, ...extras];
}

/**
 * GitHub releases → an npm-shaped document: stable releases carrying the named asset with a sha256
 * digest, at or above the security floor. `dist.tarball` + `dist.sha256`; no integrity until pinned.
 */
export function releaseDoc(tool, list) {
  const doc = { versions: {}, time: {} };
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || r.draft || r.prerelease || typeof r.tag_name !== "string") continue;
    const version = r.tag_name.replace(/^v/, "");
    if (!parseVersion(tool.parser, version) || belowFloor(tool, version)) continue;
    const a = (r.assets ?? []).find((x) => x?.name === assetName(tool, version));
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? "")?.[1];
    if (!sha256 || typeof a.browser_download_url !== "string") continue;
    doc.versions[version] = { dist: { tarball: a.browser_download_url, sha256 } };
    if (typeof r.published_at === "string") doc.time[version] = r.published_at;
  }
  return doc;
}

/**
 * Pin one version of a releaseDoc: download the tarball, refuse it unless its sha256 equals the
 * release digest, and return { version, integrity (sha512 SRI), tarball, publishedAt } or null.
 */
export async function pinRelease(doc, version, { fetchFn = globalThis.fetch } = {}) {
  const dist = doc?.versions?.[version]?.dist;
  if (!dist) return null;
  const res = await fetchFn(dist.tarball, { redirect: "follow" });
  if (!res?.ok) throw new Error(`release tarball ${dist.tarball}: HTTP ${res?.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(buf).digest("hex");
  if (got !== dist.sha256)
    throw new Error(
      `release tarball sha256 ${got} does not match the release digest ${dist.sha256}`,
    );
  return {
    version,
    integrity: `sha512-${createHash("sha512").update(buf).digest("base64")}`,
    tarball: dist.tarball,
    publishedAt: doc.time?.[version] ?? null,
  };
}
