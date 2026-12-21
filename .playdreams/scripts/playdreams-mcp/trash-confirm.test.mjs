// D2 (plan 2026-11-20 §7, §10): the confirmation an agent's Empty trash needs. Only an ask this
// server bound for the purpose, answered Yes from the Studio page, within 10 minutes, once, while
// the trash is still the one the ask showed, confirms it; every other case names its refusal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIRM_MAX_AGE_MS, createConfirmBindings } from "./trash-confirm.mjs";

const T0 = 1_000_000;
const YES = { answer: "Yes", via: "page" };
const at = (over = {}) => ({ purpose: "trash-empty", digest: "d1", now: T0 + 1000, ...over });

test("a bound ask answered Yes from the page confirms once", () => {
  const b = createConfirmBindings();
  b.bind("ask_1", { purpose: "trash-empty", digest: "d1", at: T0 });
  assert.equal(b.check("ask_1", { ...at(), answer: YES }), "ok");
  assert.equal(b.check("ask_1", { ...at(), answer: YES }), "CONFIRM_USED");
});

test("every other answer, age, purpose or trash is refused, and a refusal does not use the ask", () => {
  const b = createConfirmBindings();
  b.bind("ask_2", { purpose: "trash-empty", digest: "d1", at: T0 });
  assert.equal(b.check("ask_x", { ...at(), answer: YES }), "NOT_CONFIRMED", "not bound here");
  assert.equal(b.check("ask_2", { ...at(), answer: null }), "NOT_CONFIRMED", "unanswered");
  assert.equal(
    b.check("ask_2", { ...at(), answer: { answer: "No", via: "page" } }),
    "NOT_CONFIRMED",
  );
  assert.equal(
    b.check("ask_2", { ...at(), answer: { answer: "Yes", via: "tool" } }),
    "NOT_CONFIRMED",
  );
  assert.equal(b.check("ask_2", { ...at({ purpose: "settings" }), answer: YES }), "NOT_CONFIRMED");
  assert.equal(b.check("ask_2", { ...at({ digest: "d2" }), answer: YES }), "TRASH_CHANGED");
  const late = T0 + CONFIRM_MAX_AGE_MS + 1;
  assert.equal(b.check("ask_2", { ...at({ now: late }), answer: YES }), "CONFIRM_EXPIRED");
  assert.equal(CONFIRM_MAX_AGE_MS, 600000);
  assert.equal(b.check("ask_2", { ...at(), answer: YES }), "ok", "still usable after refusals");
});
