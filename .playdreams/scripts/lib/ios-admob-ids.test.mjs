import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMOB_TEST_PUBLISHER, admobIdProblem, admobPublisherOf } from "./ios-admob-ids.mjs";

test("Google's public test app id is a problem", () => {
  assert.ok(admobIdProblem("ca-app-pub-3940256099942544~1458002511", "app"));
});

test("a unit under the test publisher is a problem", () => {
  assert.ok(admobIdProblem("ca-app-pub-3940256099942544/2934735716", "unit"));
});

test("an app-shaped id is fine for an app and a problem for a unit", () => {
  assert.equal(admobIdProblem("ca-app-pub-1234567890123456~1", "app"), null);
  assert.ok(admobIdProblem("ca-app-pub-1234567890123456~1", "unit"));
  assert.equal(admobIdProblem("ca-app-pub-1234567890123456/1", "unit"), null);
});

test("an empty id is a problem", () => {
  assert.ok(admobIdProblem("", "app"));
  assert.ok(admobIdProblem(undefined, "unit"));
});

test("publisherOf reads both shapes", () => {
  assert.equal(admobPublisherOf("ca-app-pub-3940256099942544/2934735716"), ADMOB_TEST_PUBLISHER);
  assert.equal(admobPublisherOf("ca-app-pub-1234567890123456~1"), "ca-app-pub-1234567890123456");
  assert.equal(admobPublisherOf("nope"), null);
});
