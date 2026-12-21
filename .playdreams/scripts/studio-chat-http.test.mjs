// studio-chat-http.js (browser asset): the chat's generation header. A kept page key once carried
// Number(nonce) = NaN; the chat must then fall back to the stored nonce (character studio plan, task 3).
import assert from "node:assert/strict";
import { test } from "node:test";

const store = new Map([
  ["ssGen", "a1b2c3"],
  ["ssTabId", "tab_1"],
  ["ssToken", "tok"],
]);
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const chat = await import("./sprite-studio-assets/studio-chat-http.js");

test("a NaN page generation falls back to the stored ssGen", () => {
  globalThis.SS_PAGE = Object.freeze({ pageKey: "p", generation: Number.NaN });
  assert.equal(chat.generation(), "a1b2c3");
  assert.equal(chat.headers()["x-pd-generation"], "a1b2c3");
});

test("a real page generation wins; none at all reads the stored one", () => {
  globalThis.SS_PAGE = Object.freeze({ pageKey: "p", generation: "ffee" });
  assert.equal(chat.generation(), "ffee");
  globalThis.SS_PAGE = undefined;
  assert.equal(chat.generation(), "a1b2c3");
});
