// The update check's one network read, split out of update-check.mjs (which re-exports it): the
// template-manifest text on main of the update source — a local clone read from disk, or a
// github.com repo through api.github.com with a hard timeout. A token, when the caller passes one,
// goes only to api.github.com and never to a retired repo. Any failure is null, never a throw.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isRetiredRepo } from "./retired-repos.mjs";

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
    if (source?.kind === "local")
      return nodeFs.readFileSync(nodePath.join(source.value, MANIFEST), "utf8");
    const gh = githubRepo(source?.value);
    if (!gh || typeof fetchFn !== "function") return null;
    const url = `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${MANIFEST}?ref=main`;
    const headers = {
      Accept: "application/vnd.github.raw+json",
      "User-Agent": "playdreams-harness-update-check",
    };
    if (token && !isRetiredRepo(source.value, source)) headers.Authorization = `Bearer ${token}`;
    const ctrl = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(null);
      }, timeoutMs);
    });
    const work = (async () => {
      const res = await fetchFn(url, { headers, signal: ctrl.signal });
      if (!res?.ok) return null;
      return String(await res.text());
    })().catch(() => null);
    const v = await Promise.race([work, timeout]);
    clearTimeout(timer);
    return v;
  } catch {
    return null;
  }
}
