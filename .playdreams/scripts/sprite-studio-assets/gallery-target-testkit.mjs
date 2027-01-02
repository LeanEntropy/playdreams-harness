// Fixtures for the edit-target suites (gallery-target*.test.mjs): checkouts, a tab, a server stub.
import { createEditTarget } from "./gallery-target.js";
import { apiFetch, EDIT_TARGET_HEADER } from "./ss-common.js";

export const WT = "w-0123456789ab";
export const WT2 = "w-ba9876543210";
export const H = 3600e3;
export const TARGETS = [
  {
    checkoutId: "w-main",
    label: "Main project",
    labelSource: null,
    primary: true,
    changedAgo: 60e3,
    detail: { branch: "trunk", folder: "repo-home", head: "aaaaaaa" },
  },
  {
    checkoutId: WT,
    label: "Fix the hero run",
    labelSource: "task",
    primary: false,
    changedAgo: 3 * H,
    detail: { branch: "feat/hero-run", folder: "agent-1", head: "bbbbbbb" },
  },
  {
    checkoutId: WT2,
    label: null,
    labelSource: null,
    primary: false,
    changedAgo: 3 * H,
    detail: { branch: "feat/other", folder: "agent-2", head: "ccccccc" },
  },
];

export function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

/** A tab: its own storage, window name and picker; `answer` is what the picker returns. */
export function tab({
  search = "",
  storage = memStorage(),
  name = "ss-tab-a",
  defaultEdit = null,
  answer = WT,
  targets = () => TARGETS,
} = {}) {
  const asked = [];
  const urls = [];
  const et = createEditTarget({
    search,
    storage,
    tabName: () => name,
    fetchTargets: async () => ({ targets: targets(), defaultEdit }),
    pick: async (targets, reason) => {
      asked.push({ targets, reason });
      return answer;
    },
    replaceSearch: (s) => urls.push(s),
  });
  return { et, asked, urls, storage };
}

/** A server stub: checkout-class paths refuse without the header; records every request's header. */
export function server() {
  const seen = [];
  const fetch = async (url, init) => {
    const edit = init.headers[EDIT_TARGET_HEADER] ?? null;
    seen.push({ url, method: init.method, edit });
    const checkout = /export|sheet\/save|approve/.test(url);
    const known = edit === null || TARGETS.some((t) => t.checkoutId === edit);
    const [status, body] = !known
      ? [400, { ok: false, code: "WORKDIR_UNKNOWN", error: "no such working copy" }]
      : checkout && !edit
        ? [409, { ok: false, code: "EDIT_TARGET_REQUIRED", error: "choose where this tab saves" }]
        : [200, { ok: true, wrote: edit, items: [{ artId: "a-1" }] }];
    return { ok: status === 200, status, json: async () => body };
  };
  return { fetch, seen };
}

export const post = (t, srv, path) =>
  apiFetch(
    path,
    { method: "POST", body: {} },
    { fetch: srv.fetch, token: "t", editTarget: t.et.hook },
  );
export const get = (t, srv, path) =>
  apiFetch(path, {}, { fetch: srv.fetch, token: "t", editTarget: t.et.hook });
