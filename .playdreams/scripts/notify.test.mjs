import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig } from "./jen-config.mjs";
import { formatNotifySkip, NO_CHANNEL_REASON, notify } from "./notify.mjs";

test("notify no-ops when telegram disabled (never calls fetch)", async () => {
  let called = 0;
  const res = await notify(
    { text: "hi" },
    { telegram: { enabled: false }, secretsPresent: { telegram: false }, _resolved: {} },
    {
      fetch: async () => {
        called++;
      },
    },
  );
  assert.equal(res.sent, false);
  assert.equal(called, 0);
});

test("notify calls sendMessage when enabled", async () => {
  let url = "";
  const res = await notify(
    { text: "done" },
    {
      telegram: { enabled: true },
      secretsPresent: { telegram: true },
      _resolved: { telegramToken: "T", telegramChatId: "C" },
    },
    {
      fetch: async (u, _o) => {
        url = u;
        return { ok: true, json: async () => ({ ok: true }) };
      },
    },
  );
  assert.match(url, /botT\/sendMessage/);
  assert.equal(res.sent, true);
});

// --- I044: a skipped notify must be LOUD, never a silent no-op ---------------
test("a disabled channel returns channel:'none' with a reason (not just sent:false)", async () => {
  const res = await notify(
    { text: "hi" },
    { telegram: { enabled: false }, secretsPresent: { telegram: false }, _resolved: {} },
    { fetch: async () => assert.fail("must not call fetch") },
  );
  assert.equal(res.sent, false);
  assert.equal(res.channel, "none");
  assert.equal(res.reason, NO_CHANNEL_REASON);
});

test("a failed telegram send carries a reason too (so the caller can warn identically)", async () => {
  const res = await notify(
    { text: "hi" },
    {
      telegram: { enabled: true },
      secretsPresent: { telegram: true },
      _resolved: { telegramToken: "T", telegramChatId: "C" },
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({ ok: false, description: "chat gone" }),
      }),
    },
  );
  assert.equal(res.sent, false);
  assert.equal(res.channel, "telegram");
  assert.match(res.reason, /chat gone/);
});

test("formatNotifySkip is an unmissable banner naming the reason, the fix and the URL", () => {
  const b = formatNotifySkip({ reason: "boom", url: "http://127.0.0.1:4178/x.html" });
  assert.match(b, /NOT NOTIFIED/);
  assert.match(b, /NOTHING was sent/);
  assert.match(b, /reason: boom/);
  assert.match(b, /JEN_TELEGRAM_ENABLED/, "says how to enable the only channel");
  assert.match(b, /TELL THE USER DIRECTLY/, "there is no fallback channel — say so");
  assert.match(b, /http:\/\/127\.0\.0\.1:4178\/x\.html/);
  assert.ok(b.split("\n").length >= 6, "multi-line: it cannot be lost in a log line");
  assert.ok(
    b.split("\n").every((l) => l.startsWith("!!!")),
    "every line is prefixed so it survives interleaved output",
  );
});

test("formatNotifySkip defaults to the no-channel reason and omits an empty URL line", () => {
  const b = formatNotifySkip();
  assert.match(b, new RegExp(NO_CHANNEL_REASON));
  assert.ok(!/^!!!\s*$/m.test(b), "no blank !!! line when there is no url");
});

test("the banner names the variables the config reads", () => {
  const { telegram } = buildConfig({});
  const banner = formatNotifySkip();
  for (const name of [telegram.botTokenEnv, telegram.chatIdEnv]) {
    assert.match(banner, new RegExp(`(?<![A-Z_])${name}\\b`));
  }
});
