// Shared fixtures for the Sprite Studio HTTP route suites. A plain module, NOT a *.test.mjs:
// importing one test file from another would re-register and re-run its tests inside the
// importer's process.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createApprovals, PAGE_KEY_HEADER } from "../playdreams-mcp/approvals.mjs";
import { TOKEN_HEADER } from "../sprite-studio-auth.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { createCharacter, initStore } from "../sprite-studio-store-core.mjs";
import { makeTempDir, writeTestBudget } from "./test-tmp.mjs";

export const PORT = 4178;
export const TOKEN = "t".repeat(64);
export const NOW = () => "2026-09-09T10:00:00.000Z";
// Every suite request carries the page key, so it acts as the artist's own click (its own approval);
// paid-boundary.test.mjs strips it to prove the link token alone spends nothing.
export const PAGE_KEY = "k".repeat(64);
export const testApprovals = () => createApprovals({ pageKey: PAGE_KEY });

export function ctxFor(prefix, withCharacter = true) {
  const repoRoot = makeTempDir(prefix);
  writeTestBudget(repoRoot);
  const root = join(repoRoot, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  if (withCharacter)
    createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return { root, port: PORT, token: TOKEN, repoRoot, now: NOW, approvals: testApprovals() };
}

/** A request whose body is `body` serialized as JSON; `undefined` means no body at all. */
export function request(method, url, body, headers = {}) {
  const raw = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return rawRequest(method, url, raw, {
    ...(raw ? { "content-type": "application/json", "content-length": String(raw.length) } : {}),
    ...headers,
  });
}

/** A request whose body is exactly `raw` — used for malformed JSON and for image uploads. */
export function rawRequest(method, url, raw, headers = {}) {
  const stream = Readable.from(raw ? [raw] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = {
    host: `127.0.0.1:${PORT}`,
    origin: `http://127.0.0.1:${PORT}`,
    [TOKEN_HEADER]: TOKEN,
    [PAGE_KEY_HEADER]: PAGE_KEY,
    ...headers,
  };
  return stream;
}

export function res() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(c, h) {
      this.statusCode = c;
      this.headers = h;
    },
    end(b) {
      this.body = b;
    },
    json() {
      return JSON.parse(this.body);
    },
  };
}
