import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  formatDesignNumber,
  highWater,
  nextDesignNumber,
  parseDesignNumbers,
} from "./design-number.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "design-number.mjs");

function scratch() {
  const dir = makeTempDir("design-number-");
  return {
    dir,
    hwm: join(dir, "design-numbers.json"),
    log: join(dir, "design-log.md"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("formatDesignNumber pads to four digits", () => {
  assert.equal(formatDesignNumber(65), "D-0065");
  assert.equal(formatDesignNumber(1), "D-0001");
});

test("parseDesignNumbers finds D-0065, D-65 and inline mentions", () => {
  const text = "## D-0065 — Cap vault kinds\nSupersedes D-12.\nprose mentioning D-7 too\n";
  assert.deepEqual(parseDesignNumbers(text), [65, 12, 7]);
});

test("highWater reads the max across the log and the reserved mark", () => {
  const s = scratch();
  try {
    writeFileSync(s.log, "## D-0003 — one\n## D-0009 — two\n");
    assert.equal(highWater({ hwmFile: s.hwm, logFile: s.log }), 9);
    writeFileSync(s.hwm, JSON.stringify({ version: 1, reserved: 20 }));
    assert.equal(highWater({ hwmFile: s.hwm, logFile: s.log }), 20); // reserved beats the log
  } finally {
    s.cleanup();
  }
});

test("nextDesignNumber allocates one past the log and reserves it", () => {
  const s = scratch();
  try {
    writeFileSync(s.log, "## D-0009 — two\n");
    const a = nextDesignNumber({ hwmFile: s.hwm, logFile: s.log });
    assert.deepEqual([a.number, a.value, a.locked], ["D-0010", 10, true]);
    // reserved, so a SECOND call (log unchanged) does not hand back the same number
    const b = nextDesignNumber({ hwmFile: s.hwm, logFile: s.log });
    assert.equal(b.number, "D-0011");
    assert.equal(JSON.parse(readFileSync(s.hwm, "utf8")).reserved, 11);
  } finally {
    s.cleanup();
  }
});

test("nextDesignNumber starts at D-0001 with no log and no mark", () => {
  const s = scratch();
  try {
    assert.equal(nextDesignNumber({ hwmFile: s.hwm, logFile: s.log }).number, "D-0001");
  } finally {
    s.cleanup();
  }
});

// The whole point: concurrent allocators must never collide on a number.
test("concurrent CLI allocations yield a distinct number each", async () => {
  const s = scratch();
  try {
    mkdirSync(s.dir, { recursive: true });
    const runs = await Promise.all(
      Array.from({ length: 6 }, () =>
        execFileP(process.execPath, [CLI, "next", "--file", s.hwm, "--root", s.dir]),
      ),
    );
    const numbers = runs.map((r) => r.stdout.trim());
    assert.equal(new Set(numbers).size, 6, `expected 6 distinct numbers, got ${numbers.join(",")}`);
  } finally {
    s.cleanup();
  }
});
