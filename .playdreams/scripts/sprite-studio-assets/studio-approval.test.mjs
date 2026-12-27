// The approval card shows what it approves (Sol review 2026-12-20 S6): a character publish plan has
// no prompt, so the card names the character, revision, destination and included extras. Every
// value is set as text (textContent), never parsed as HTML.
import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalCards } from "./studio-approval.js";

// A minimal DOM: elements with children, className, textContent and the methods the card uses.
class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.className = "";
    this.attrs = {};
    this.ownText = "";
    this.classList = { add: (...c) => (this.className += ` ${c.join(" ")}`) };
  }
  set textContent(v) {
    this.ownText = String(v);
    this.children = [];
  }
  get textContent() {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set innerHTML(_v) {
    throw Error("innerHTML is never used");
  }
  append(...n) {
    this.children.push(...n);
  }
  replaceChildren(...n) {
    this.children = n;
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  addEventListener() {}
  querySelectorAll() {
    return [];
  }
}
globalThis.document = { createElement: (tag) => new Node(tag) };
globalThis.SS_PAGE = { pageKey: "k".repeat(64) };

function render(card) {
  const log = new Node("div");
  const cards = approvalCards({ log, settings: new Node("div"), post: async () => {}, say() {} });
  cards.show(card);
  return log.children[0];
}

const lines = (node) => node.children.map((c) => c.textContent);

const publishCard = (plan) => ({
  requestId: `apr_${"1".repeat(24)}`,
  name: "char_publish",
  kind: "destructive",
  state: "pending",
  planDigest: "a".repeat(64),
  plan,
});

test("a character publish card names the character, revision, destination and extras", () => {
  const card = render(
    publishCard({
      v: 1,
      action: "char_publish",
      id: "hero",
      rev: `r1-${"b".repeat(64)}`,
      profile: "godot4",
      destination: "game/characters",
      extrasSha256: "c".repeat(64),
      includes: { sockets: 1, loadouts: 2, items: 1, springs: 1, faceClips: 3, eyeAtlas: true },
    }),
  );
  const text = lines(card).join("\n");
  assert.match(text, /hero/);
  assert.match(text, new RegExp(`r1-${"b".repeat(64)}`));
  assert.match(text, /game\/characters/);
  assert.match(text, /godot4/);
  assert.match(text, /1 socket/);
  assert.match(text, /2 loadouts/);
  assert.match(text, /1 item/);
  assert.match(text, /1 spring/);
  assert.match(text, /3 face clips/);
  assert.match(text, /eye atlas/);
});

test("a publish with extension values lists every one, as the server worded it", () => {
  const line = "Wet coat: Wetness 0.4, Fur length 0.06";
  const plan = { v: 1, action: "char_publish", id: "fox", rev: "r1-x", profile: "web-three" };
  const text = lines(
    render(
      publishCard({ ...plan, destination: "public", includes: { sockets: 0, extensions: [line] } }),
    ),
  );
  assert.ok(text.includes(line), text.join("\n"));
  assert.doesNotMatch(text.join("\n"), /no extras/);
});

test("a publish with no extras says so, and plan text stays text", () => {
  const card = render(
    publishCard({
      v: 1,
      action: "char_publish",
      id: "<img src=x onerror=alert(1)>",
      rev: "r1-x",
      profile: "web-three",
      destination: "public/characters",
      extrasSha256: null,
      includes: null,
    }),
  );
  const text = lines(card).join("\n");
  assert.match(text, /<img src=x onerror=alert\(1\)>/, "shown literally as text");
  assert.match(text, /no extras/);
});

test("an image plan still shows its prompt and refs", () => {
  const card = render({
    requestId: `apr_${"2".repeat(24)}`,
    name: "art_generate_image",
    state: "pending",
    quote: { usd: 0.04, model: "m", count: 1 },
    planDigest: "d".repeat(64),
    plan: { prompt: "a red fox", refs: [{}, {}] },
  });
  assert.match(lines(card).join("\n"), /a red fox · 2 ref\(s\)/);
});

test("a card pushed by the page's publish route shows the same publish details", async () => {
  const { createApprovals } = await import("../playdreams-mcp/approvals.mjs");
  const pushed = [];
  const approvals = createApprovals({
    pageKey: "p".repeat(64),
    broadcast: (_e, d) => pushed.push(d),
  });
  const plan = {
    v: 1,
    action: "char_publish",
    id: "hero",
    rev: "r1-page",
    profile: "godot4",
    destination: "game/characters",
    includes: { sockets: 0, loadouts: 0, items: 2, springs: 0, faceClips: 0, eyeAtlas: false },
  };
  const planDigest = "e".repeat(64);
  await approvals.confirmRequest(
    {},
    { name: "char_publish", opArgs: { planDigest }, planDigest, plan },
  );
  const text = lines(render(pushed[0])).join("\n");
  assert.match(text, /hero/);
  assert.match(text, /r1-page/);
  assert.match(text, /game\/characters/);
  assert.match(text, /godot4/);
  assert.match(text, /2 items/);
});
