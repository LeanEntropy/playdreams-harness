import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MissingVariableError,
  renderStrict,
  TemplateError,
  variablesToObject,
} from "./overlay-template.mjs";

test("a top-level variable with no key fails instead of rendering blank", () => {
  assert.throws(() => renderStrict("Hi {{name}} {{price}}", { name: "A" }), MissingVariableError);
  assert.throws(() => renderStrict("{{price}}", {}), /undefined variable\(s\): price/);
});

test("escape applies to {{var}} only; {{{var}}} and {{&var}} are raw", () => {
  const v = { t: "A & <b>" };
  assert.equal(renderStrict("{{t}}", v), "A &amp; &lt;b&gt;");
  assert.equal(renderStrict("{{{t}}}|{{&t}}", v), "A & <b>|A & <b>");
  assert.equal(renderStrict("{{t}}", v, { escape: false }), "A & <b>");
});

test("sections iterate lists, enter objects, gate on booleans; inverted sections invert", () => {
  const v = { items: [{ n: "a" }, { n: "b" }], stats: { atk: "9" }, on: true, off: false };
  assert.equal(renderStrict("{{#items}}[{{n}}]{{/items}}", v), "[a][b]");
  assert.equal(renderStrict("{{#stats}}{{atk}}{{/stats}}|{{stats.atk}}", v), "9|9");
  assert.equal(renderStrict("{{#on}}y{{/on}}{{#off}}n{{/off}}{{^off}}!{{/off}}", v), "y!");
  assert.equal(renderStrict("a{{! a comment }}b", {}), "ab");
});

test("names inside a section are not strict-checked (Mustache scoping)", () => {
  assert.equal(renderStrict("{{#items}}{{missing}}{{/items}}", { items: [{}] }), "");
});

test("malformed templates fail loudly", () => {
  assert.throws(() => renderStrict("{{#a}}x", { a: true }), TemplateError);
  assert.throws(() => renderStrict("{{#a}}x{{/b}}", { a: true }), TemplateError);
  assert.throws(() => renderStrict("{{> partial}}", {}), TemplateError);
  assert.throws(() => renderStrict("{{a", { a: "x" }), TemplateError);
});

test("variablesToObject rejects a duplicate key", () => {
  assert.deepEqual(variablesToObject([{ key: "a", value: "1" }]), { a: "1" });
  const dup = [
    { key: "a", value: "1" },
    { key: "a", value: "2" },
  ];
  assert.throws(() => variablesToObject(dup), /duplicate/);
});
