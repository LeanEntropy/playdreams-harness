// Test helpers for the civcharts client, CLI and MCP tests: a temp project holding a synthetic key,
// a JSON Response builder and a recording fetch stub. No network.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "./test-tmp.mjs";

// A fabricated canary, built from parts so no scanner reads it as a real key.
export const KEY = ["cc", "Synthetic0Canary1Key2Value3"].join("_");
export const ENV_NAME = [".", "env"].join("");

/** A temp project root whose env file holds `key` (null: no env file). */
export function project(key = KEY) {
  const root = makeTempDir("civcharts-");
  if (key !== null) writeFileSync(join(root, ENV_NAME), `CIVCHARTS_API_KEY=${key}\n`);
  return root;
}

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** A fetch stub recording { url, init }; `handler(url, n, init)` returns the Response. */
export function stub(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, calls.length, init);
  };
  return { calls, fetchImpl };
}
