import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stampLineCount } from "./line-cap-frozen.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

test("every Sprite Studio source file stays within 300 lines", () => {
  const assets = join(HERE, "sprite-studio-assets");
  const files = [
    ...readdirSync(HERE)
      .filter((n) => /^sprite-studio-.*\.mjs$/.test(n) && !n.endsWith(".test.mjs"))
      .map((n) => join(HERE, n)),
    ...readdirSync(assets)
      .filter((n) => /\.(js|css)$/.test(n))
      .map((n) => join(assets, n)),
    join(HERE, "lib", "sprite-studio-take-fixture.mjs"),
    join(HERE, "jen-frames-atlas.mjs"),
  ];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    // Minus the one-line script-run stamp (line-cap-frozen.mjs) — not module code.
    const lines = text.split("\n").length - stampLineCount(text);
    assert.ok(lines <= 300, `${f}: ${lines} lines`);
  }
});
