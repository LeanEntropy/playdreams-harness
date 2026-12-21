import assert from "node:assert/strict";
import { test } from "node:test";
import { channelState, pdTools } from "./pd-tools.mjs";

const ON = { studio: { channelPush: true } };
const client = (name) => ({ clientInfo: { name } });

test("channelState is live only with the switch on, a Claude Code client and PLAYDREAMS_CHANNEL_FLAG=1 (all eight combinations)", () => {
  for (const push of [true, false])
    for (const cc of [true, false])
      for (const flag of [true, false]) {
        const s = channelState(
          push ? ON : {},
          client(cc ? "claude-code" : "cursor"),
          flag ? { PLAYDREAMS_CHANNEL_FLAG: "1" } : {},
        );
        const label = `push=${push} claudeCode=${cc} flag=${flag}`;
        assert.equal(s.pushEnabled, push, label);
        assert.equal(s.clientIsClaudeCode, cc, label);
        assert.equal(s.flagged, flag, label);
        assert.equal(s.live, push && cc && flag, label);
      }
});

test('channelState counts only the exact value "1" as flagged', () => {
  for (const v of ["0", "true", "", " 1", undefined])
    assert.equal(
      channelState(ON, client("claude-code"), { PLAYDREAMS_CHANNEL_FLAG: v }).live,
      false,
    );
  assert.equal(channelState(ON, client("claude-code"), undefined).flagged, false);
});

test("pd_status shows flagged from the env it was given", async () => {
  const status = (env) =>
    pdTools({ getConfig: () => ON, getClient: () => client("claude-code"), env })
      .find((t) => t.name === "pd_status")
      .handler();
  const read = async (env) => {
    const r = await status(env);
    return r?.content ? JSON.parse(r.content[0].text) : r;
  };
  const on = await read({ PLAYDREAMS_CHANNEL_FLAG: "1" });
  assert.equal(on.channel.flagged, true);
  assert.equal(on.channel.live, true);
  const off = await read({});
  assert.equal(off.channel.flagged, false);
  assert.equal(off.channel.live, false);
});
