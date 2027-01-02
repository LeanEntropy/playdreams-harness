import assert from "node:assert/strict";
import { test } from "node:test";
import { objectsToCsv, parseCsv, toCsv } from "./metrics-csv.mjs";

test("a field with comma, quote and newline round-trips", () => {
  const tricky = 'a,b "c"\nd';
  const csv = toCsv(
    ["k", "v"],
    [
      ["x", tricky],
      ["y", 3],
    ],
  );
  const { header, rows } = parseCsv(csv);
  assert.deepEqual(header, ["k", "v"]);
  assert.deepEqual(rows, [
    { k: "x", v: tricky },
    { k: "y", v: "3" },
  ]);
});

test("CRLF input parses to the same rows as LF input", () => {
  const lf = "a,b\n1,2\n3,4\n";
  const crlf = "a,b\r\n1,2\r\n3,4\r\n";
  assert.deepEqual(parseCsv(crlf), parseCsv(lf));
  assert.deepEqual(parseCsv(lf).rows, [
    { a: "1", b: "2" },
    { a: "3", b: "4" },
  ]);
});

test("objectsToCsv writes the columns in order, blanks for missing keys", () => {
  assert.equal(objectsToCsv(["a", "b"], [{ b: 2, a: 1 }, { a: 5 }]), "a,b\n1,2\n5,\n");
});
