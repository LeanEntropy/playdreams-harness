import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_SENTENCES,
  AUTH_REASONS,
  agentSentence,
  FIX_LINES,
  fixLine,
  REASONS,
  trialWarningLine,
} from "./pd-key-reasons.mjs";

test("every auth reason has one fixed agent sentence; the design's are verbatim", () => {
  assert.deepEqual(Object.keys(AGENT_SENTENCES).sort(), [...AUTH_REASONS].sort());
  assert.equal(AUTH_REASONS.length, 9);
  for (const r of AUTH_REASONS) assert.equal(AGENT_SENTENCES[r].includes("\n"), false, r);
  assert.equal(
    AGENT_SENTENCES["trial-ended"],
    "Your PlayDreams trial has ended, so I'm using the offline copies. Want me to sign you in? It's free with Google or GitHub and usually one click.",
  );
  assert.equal(
    AGENT_SENTENCES["no-key"],
    "PlayDreams hosted services need a free sign-in on this machine, so I'm using the offline copies. Want me to sign you in? It's free with Google or GitHub and usually one click.",
  );
  assert.equal(
    AGENT_SENTENCES.rotated,
    "This PlayDreams key was replaced by a newer one, so I'm using the offline copies. Want me to sign you in again? It's free with Google or GitHub and usually one click.",
  );
  assert.equal(agentSentence("origin"), null);
  assert.equal(
    trialWarningLine(2),
    '[PlayDreams] Trial ends in 2 days. Sign in free with Google or GitHub to keep the hosted services: say "sign me in" or open the Keys page.',
  );
  assert.match(trialWarningLine(1), /Trial ends in 1 day\./);
  assert.match(trialWarningLine(0), /Trial ends today\./);
});

test("the trial reasons have fix lines", () => {
  assert.match(fixLine("trial-ended"), /trial has ended.*pd-key\.mjs connect/);
  assert.match(fixLine("trial-daily-limit"), /resets 00:00 UTC/);
});

test("every reason has exactly one fix line", () => {
  assert.ok(REASONS.length > 0);
  assert.deepEqual([...REASONS].sort(), Object.keys(FIX_LINES).sort());
  for (const r of REASONS) {
    assert.equal(typeof FIX_LINES[r], "string", r);
    assert.ok(FIX_LINES[r].length > 0, r);
    assert.equal(FIX_LINES[r].includes("\n"), false, r);
  }
});

test("the design's fix lines are verbatim", () => {
  assert.equal(
    FIX_LINES["not-allowlisted"],
    "Sign-up is paused right now (abuse protection). Retry later, or use an invite: pd-key.mjs login --github <login> --invite <code>",
  );
  assert.equal(
    FIX_LINES.unreachable,
    "pd-auth unreachable. Retry later; check pd-admin health (owner)",
  );
  assert.equal(FIX_LINES.revoked, "Access removed. Ask the owner (pd-admin users list)");
  assert.equal(FIX_LINES.suspended, FIX_LINES.revoked);
});

test("fixLine fills the placeholders", () => {
  assert.equal(
    fixLine("identity-mismatch", { proven: "a", typed: "b" }),
    "The proof was for a, not b. Re-run: pd-key.mjs login --github a",
  );
  assert.ok(fixLine("rotated", {}).includes("<your-github-username>"));
  assert.equal(
    fixLine("rotated", { login: "me" }),
    "Your key was rotated. Re-run: pd-key.mjs login --github me",
  );
  assert.equal(
    fixLine("scope-forbidden", { login: "me", service: "templates" }),
    "Ask the owner to grant templates: pd-admin users scopes me <scopes>",
  );
  assert.equal(fixLine("nope"), fixLine("unknown"));
});
