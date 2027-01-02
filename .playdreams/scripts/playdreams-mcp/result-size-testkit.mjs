// Fixture stores for the result-size measurement (plan R8.1; imported by tests only, never by the
// server): an art registry of N generated records plus the largest record each kind supports, a
// chat store holding M artist messages, and a full studio page state. Everything is built through
// the same writers the studio uses (recordArt, refreshArt, createChatStore), so the measured result
// is the one a caller would get.
import * as nodeFs from "node:fs";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { newArtId, registryPaths, validateEvent } from "../art-registry.mjs";
import { recordArt } from "../art-registry-record.mjs";
import { buildCreated } from "../art-registry-record-build.mjs";
import { refreshArt } from "../art-registry-refresh.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { encodePng } from "../png-codec.mjs";
import { createChatStore } from "./chat-store.mjs";
import { chatTools } from "./chat-tools.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { MAX_UNTRUSTED } from "./untrusted.mjs";

const png = (n) =>
  encodePng({ width: 1, height: 1, data: Buffer.from([n & 255, (n >> 8) & 255, 7, 255]) });
const words = (n, seed) => Array.from({ length: n }, (_, i) => `w${(i * 7 + seed) % 97}`).join(" ");
// The longest string a result can carry: untrusted() caps every string at MAX_UNTRUSTED.
export const LONG = (seed) => words(2000, seed).slice(0, MAX_UNTRUSTED);
const ACTOR = { type: "agent", name: "jen", via: "mcp", sessionId: "s-1234" };
const GEN = {
  tool: "art-gen",
  provider: "openai",
  model: "gpt-image-2",
  op: "generate",
  params: { size: "1024x1024", quality: "high", background: "transparent", seed: 7 },
  requestId: "req_0123456789",
};

function put(root, rel, buf) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), buf);
  return join(root, rel);
}

/**
 * artFixture({ records }) → { root, studio, artIds, largestId, largestPath, setId }. `records`
 * generated records with a realistic prompt and label; then the largest single record (every
 * string at the untrusted cap) and the largest set record (200 members, the untrusted array cap).
 */
export function artFixture({ records = 500 } = {}) {
  const root = makeTempDir("pd-result-size-");
  put(root, ".playdreams/config.json", Buffer.from('{"gameDir":"Game","gameDirMode":"subdir"}'));
  // The bulk records go in as one append (recordArt per record takes about 0.1 s each): the same
  // `created` events recordArt writes, built by the same buildCreated.
  const artIds = [];
  const lines = [];
  for (let i = 0; i < records; i++) {
    const abs = put(root, `Game/art/d${i % 20}/asset-${i}.png`, png(i));
    const prompt = { user: words(40, i), sent: words(90, i) };
    const input = { files: [abs], origin: "generated", label: `asset ${i}`, character: "hero" };
    const ev = buildCreated(root, { ...input, actor: ACTOR, generator: GEN, prompt }, nodeFs);
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    const out = { v: 1, ...ev, artId: newArtId(Date.UTC(2026, 0, 1) + i * 1000), at };
    validateEvent(out);
    artIds.push(out.artId);
    lines.push(JSON.stringify(out));
  }
  const reg = registryPaths(root);
  mkdirSync(reg.dir, { recursive: true });
  appendFileSync(reg.events, `${lines.join("\n")}\n`);
  const big = put(root, `Game/art/${"deep/".repeat(40)}largest.png`, png(60001));
  const largest = recordArt(root, {
    files: [big],
    origin: "generated",
    label: LONG(1),
    character: "hero",
    assetKey: LONG(2),
    actor: ACTOR,
    generator: GEN,
    prompt: { user: LONG(3), sent: LONG(4) },
    parents: artIds.slice(0, 200),
  });
  const members = Array.from({ length: 200 }, (_, i) =>
    put(root, `Game/art/set/m-${i}.png`, png(i)),
  );
  const set = recordArt(root, { files: members, kind: "set", origin: "rendered", label: LONG(5) });
  for (let n = 0; n < 500 && !refreshArt(root).complete; n++);
  const studio = { root: join(root, ".playdreams/var/sprite-studio"), repoRoot: root };
  return {
    root,
    studio,
    artIds,
    largestId: largest.artId,
    largestPath: `Game/art/${"deep/".repeat(40)}largest.png`,
    setId: set.artId,
  };
}

/**
 * chatFixture({ messages, longest }) → { read() }: a host chat store holding `messages` artist
 * messages for one session (the last `longest` at the reply cap), read through the chat_read tool.
 */
export function chatFixture({ messages = 200, longest = 20 } = {}) {
  let t = 1_000_000;
  const now = () => t++;
  let store = null;
  const hub = createLinkHub({ now, onChange: () => store?.linksChanged() });
  store = createChatStore({ hub, hostLinkId: "lnk_host", now, isAlive: () => true });
  hub.register({ linkId: "lnk_a", pid: 100, client: "claude-code", channel: false });
  for (let i = 0; i < messages; i++) {
    const text = i >= messages - longest ? words(4000, i).slice(0, 16_000) : words(30, i);
    store.accept({ tabId: "t1", text, linkId: "lnk_a" });
  }
  const runtime = { chat: async (op, body) => store[op]("lnk_a", body) };
  const read = chatTools({ runtime }).find((x) => x.name === "chat_read");
  return { read: (args = {}) => read.handler(args) };
}

/** A full studio page state as the page posts it (studio-chat.js answerState), every slot filled. */
export function studioStateFixture(artIds) {
  const filters = { kind: "sprite", origin: "generated", actor: "agent:jen", model: "gpt-image-2" };
  const tab = {
    requestId: "r1",
    tabId: "t1",
    route: `/gallery?${new URLSearchParams({ ...filters, text: LONG(6).slice(0, 200) })}`,
    tab: "gallery",
    selection: artIds.slice(0, 200),
    filters: { ...filters, text: LONG(6).slice(0, 200) },
    filtersByTab: { gallery: filters, sprites: filters, trash: filters },
    view: { mode: "grid", size: "large", sort: "newest", edit: "main" },
    query: { ...filters },
    visible: [],
    modal: "work-on-dialog",
    playback: null,
    lastError: LONG(7),
  };
  return { requestState: async () => ({ tabs: [tab] }) };
}
