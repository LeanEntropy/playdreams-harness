// The studio chat's transport to the host: this browser tab's id, the token + generation headers,
// and JSON post/get that throw the host's { code, error }. Shared by the chat (studio-chat.js) and
// the image threads (studio-thread.js).
import { editTargetHeaders, sessionToken, TOKEN_HEADER } from "./ss-common.js";

const TAB_KEY = "ssTabId";
export const tabId = (() => {
  let t = sessionStorage.getItem(TAB_KEY);
  if (!t) {
    t = `tab_${crypto.getRandomValues(new Uint32Array(2)).join("")}`;
    sessionStorage.setItem(TAB_KEY, t);
  }
  return t;
})();
// A kept page key once carried Number(nonce) = NaN: fall back to the stored nonce then too.
export const generation = () => globalThis.SS_PAGE?.generation || sessionStorage.getItem("ssGen");
export const headers = (extra = {}) => ({
  [TOKEN_HEADER]: sessionToken(),
  "x-pd-generation": String(generation()),
  "Content-Type": "application/json",
  // The tab's edit target: a store-class action (studio_work_on) records it when the tab has one.
  ...editTargetHeaders(),
  ...extra,
});

async function answer(r) {
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error ?? `request failed (${r.status})`), { code: j.code });
  return j;
}

export async function post(path, body, extra) {
  return answer(await fetch(path, { method: "POST", headers: headers(extra), body: JSON.stringify(body), cache: "no-store" }));
}

export async function get(path, extra) {
  return answer(await fetch(path, { headers: headers(extra), cache: "no-store" }));
}
