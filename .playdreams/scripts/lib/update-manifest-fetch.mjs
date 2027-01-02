// The update check's one network read, split out of update-check.mjs (which re-exports it): the
// template-manifest text of the newest codex-v* release of the update source — a local clone read from disk, or a
// github.com repo through api.github.com with a hard timeout. A token, when the caller passes one,
// goes only to api.github.com. Any failure is null, never a throw.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isOurs, markOf, tagOf, versionsIn } from "./codex-release.mjs";

export const FETCH_TIMEOUT_MS = 1500;
const MANIFEST = ".playdreams/template-manifest.json";

/** {owner, repo} for a github.com https/ssh URL; null for any other host. */
export function githubRepo(url) {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url ?? ""));
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** The raw template-manifest text at `source`, or null on ANY failure. */
export async function fetchManifestText({
  source,
  fetchFn = globalThis.fetch,
  token = null,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  try {
    if (source?.kind === "local") {
      if (!isOurs(markOf(source.value))) return null;
      return nodeFs.readFileSync(nodePath.join(source.value, MANIFEST), "utf8");
    }
    const gh = githubRepo(source?.value);
    if (!gh || typeof fetchFn !== "function") return null;
    const api = `https://api.github.com/repos/${gh.owner}/${gh.repo}`;
    const headers = {
      Accept: "application/vnd.github.raw+json",
      "User-Agent": "playdreams-harness-update-check",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const ctrl = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(null);
      }, timeoutMs);
    });
    const work = (async () => {
      const read = async (url) => {
        const res = await fetchFn(url, { headers, signal: ctrl.signal });
        return res?.ok ? String(await res.text()) : null;
      };
      const latest = versionsIn(await read(`${api}/git/matching-refs/tags/${tagOf("")}`)).at(-1);
      return latest ? read(`${api}/contents/${MANIFEST}?ref=${tagOf(latest)}`) : null;
    })().catch(() => null);
    const v = await Promise.race([work, timeout]);
    clearTimeout(timer);
    return v;
  } catch {
    return null;
  }
}
