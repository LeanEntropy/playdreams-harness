// The Keys page defaults table against the code that applies each default: telemetry, Jen and the
// Companion helpers through their own functions, the rest by the literal at the read site. Every
// entry is a non-secret registered key that is a page row.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { lifecycleDaysFromEnv } from "../companion-lifecycle.mjs";
import { cloudflareEnabled } from "../companion-registry.mjs";
import { buildConfig } from "../jen-config.mjs";
import { spendCaps } from "../spend-limits.mjs";
import { entryOf, kindOf } from "./env-catalogue.mjs";
import { defaultOf, formatDefault, KEY_DEFAULTS } from "./env-defaults.mjs";
import { PAGE_KEYS } from "./env-groups.mjs";
import { isSecretKey } from "./env-keys.mjs";
import { resolveRetention } from "./screenshot-retention.mjs";
import { INSIGHTS_SWITCH, LESSONS_SWITCH, shareFlags } from "./share-switches.mjs";
import { telemetrySwitch } from "./telemetry-switch.mjs";

const leaves = (o, p = "") =>
  Object.entries(o ?? {}).flatMap(([k, v]) =>
    v && typeof v === "object" ? leaves(v, `${p}${k}.`) : [[`${p}${k}`, v]],
  );

test("every default is a non-secret page row, and the catalogue carries it", () => {
  for (const key of Object.keys(KEY_DEFAULTS)) {
    assert.ok(PAGE_KEYS.includes(key), key);
    assert.ok(!isSecretKey(key), key);
    assert.equal(entryOf(key).default, defaultOf(key), key);
  }
  assert.equal(entryOf("OPENAI_API_KEY").default, null);
  assert.equal(defaultOf("GODOT_BIN"), null);
});

test("HARNESS_TELEMETRY defaults to on (the switch's own resolver)", () => {
  const sw = telemetrySwitch({});
  assert.deepEqual([sw.on, sw.source], [true, "default"]);
  assert.equal(defaultOf("HARNESS_TELEMETRY"), "on");
});

test("the insights switch defaults to on (its own resolver), shown as a switch", () => {
  // lessons in the re-enabled mode: sharing is paused (LESSONS_SHARING_ENABLED), its default is on
  assert.deepEqual(shareFlags({}, { lessonsEnabled: true }), { lessons: true, insights: true });
  const key = INSIGHTS_SWITCH;
  assert.equal(defaultOf(key), "on", key);
  assert.equal(kindOf(key), "bool", key);
  assert.equal(formatDefault(key, kindOf(key), defaultOf(key)), "on", key);
  assert.ok(PAGE_KEYS.includes(key), `${key} is a Keys page row`);
  assert.equal(entryOf(key).showValue, true, `${key} value is shown (a switch, not a secret)`);
});

test("lesson sharing paused: its switch has no Keys row and no listed default", () => {
  assert.ok(!PAGE_KEYS.includes(LESSONS_SWITCH));
  assert.equal(defaultOf(LESSONS_SWITCH), null);
});

test("PLAYDREAMS_SCREENSHOT_RETENTION defaults to the retention resolver's own default", () => {
  assert.equal(String(resolveRetention({}).keep), defaultOf("PLAYDREAMS_SCREENSHOT_RETENTION"));
});

test("Jen defaults: buildConfig({}) holds each value where setting the key changes it", () => {
  const base = new Map(leaves(buildConfig({})));
  for (const [key, d] of Object.entries(KEY_DEFAULTS)) {
    if (d.from !== "jen-config.mjs") continue;
    const probe = d.value === "false" ? "true" : /^[\d.]+$/.test(d.value) ? "77" : "zz-probe";
    const moved = leaves(buildConfig({ [key]: probe })).filter(([p, v]) => base.get(p) !== v);
    assert.ok(moved.length, `${key} changes nothing in buildConfig`);
    for (const [p] of moved) assert.equal(String(base.get(p)), d.value, `${key} at ${p}`);
  }
});

test("Companion and wrapper defaults match the read sites", () => {
  assert.equal(String(lifecycleDaysFromEnv({})), defaultOf("COMPANION_LIFECYCLE_DAYS"));
  assert.equal(String(cloudflareEnabled({})), defaultOf("COMPANION_CLOUDFLARE_ENABLED"));
  const literal = {
    COMPANION_PORT: "4178",
    COMPANION_CLOUDFLARE_ROUTER_PORT: "4100",
    COMPANION_CLOUDFLARE_TUNNEL: '"companion"',
    COMPANION_CLOUDFLARE_R2_BUCKET: '"companion-sites"',
  };
  for (const [key, lit] of Object.entries(literal)) {
    const src = readFileSync(new URL(`../${KEY_DEFAULTS[key].from}`, import.meta.url), "utf8");
    assert.ok(src.includes(`${key} ?? ${lit}`), `${key} ?? ${lit} in ${KEY_DEFAULTS[key].from}`);
    assert.equal(lit.replace(/"/g, ""), defaultOf(key));
  }
  const batch = new URL(`../${KEY_DEFAULTS.MCPWRAP_MAX_OPS.from}`, import.meta.url);
  if (existsSync(batch)) {
    const src = readFileSync(batch, "utf8");
    assert.ok(src.includes(`MAX_OPS_DEFAULT = ${defaultOf("MCPWRAP_MAX_OPS")};`));
    assert.match(src, /MCPWRAP_MAX_OPS[^\n]*MAX_OPS_DEFAULT/);
  }
});

test("the gallery roots and the wrapper switches match their read sites", () => {
  const gallery = readFileSync(new URL("../companion-gallery.mjs", import.meta.url), "utf8");
  assert.ok(gallery.includes(`const DEFAULT_ROOTS = "${defaultOf("JEN_GALLERY_ROOTS")}";`));
  assert.ok(gallery.includes('str(e, "JEN_GALLERY_ROOTS", DEFAULT_ROOTS)'));
  for (const key of [
    "MCPWRAP_FORCE_CLI",
    "MCPWRAP_NO_REFLECTION",
    "MCPWRAP_NO_GATE",
    "MCPWRAP_BENCH",
  ]) {
    const url = new URL(`../${KEY_DEFAULTS[key].from}`, import.meta.url);
    if (!existsSync(url)) continue;
    // Only "1" turns the switch on: unset is off.
    assert.ok(readFileSync(url, "utf8").includes(`process.env.${key} === '1'`), key);
    assert.equal(formatDefault(key, kindOf(key), defaultOf(key)), "off", key);
  }
});

test("the spend limits default to the spend-limits table", () => {
  const caps = spendCaps(null, {});
  assert.equal(String(caps.perRunUsd), defaultOf("SPRITE_STUDIO_MAX_USD_PER_RUN"));
  assert.equal(String(caps.perDayUsd), defaultOf("SPRITE_STUDIO_MAX_USD_PER_DAY"));
  assert.equal(String(caps.perMonthUsd), defaultOf("JEN_MONTHLY_BUDGET_USD"));
  assert.equal(String(caps.approvalAboveUsd), defaultOf("JEN_APPROVAL_ABOVE_USD"));
});

test("a default is written by its kind: $ for USD, on / off for a switch, else as it is", () => {
  const text = (k) => formatDefault(k, kindOf(k), defaultOf(k));
  assert.equal(text("SPRITE_STUDIO_MAX_USD_PER_DAY"), "$25.00");
  assert.equal(text("JEN_APPROVAL_ABOVE_USD"), "$0.50");
  assert.equal(text("JEN_FIGMA_ENABLED"), "off");
  assert.equal(text("COMPANION_PORT"), "4178");
  assert.equal(text("JEN_GEMINI_MODEL"), "gemini-3-pro-image");
  assert.equal(text("HARNESS_TELEMETRY"), "on");
  assert.equal(entryOf("JEN_MONTHLY_BUDGET_USD").defaultText, "$10.00");
  assert.equal(entryOf("OPENAI_API_KEY").defaultText, null, "a secret never shows a default");
  assert.equal(formatDefault("X", "bool", null), null);
});
