// The Windows preset is appended without touching a byte of the others, the right one is chosen, and a
// missing export template is named by file and Godot version.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lintExportPresets } from "../lint-export-presets.mjs";
import { PRESET_TEXT } from "./windows-build-testkit.mjs";
import {
  addWindowsPreset,
  readPresets,
  resolveWindowsPreset,
  windowsTemplate,
} from "./windows-preset.mjs";

const WEB = `[preset.0]\n\nname="Web"\nplatform="Web"\nrunnable=true\nexclude_filter="addons/gut/*,tests/*"\n\n[preset.0.options]\n\nhtml/head_include="<a [x]>"\n`;
const win = (name, i = 0, extra = "") =>
  `[preset.${i}]\n\nname="${name}"\nplatform="Windows Desktop"\n${extra}\n[preset.${i}.options]\n\n`;

test("add: appended after the others, whose bytes stay as they were, line endings included", () => {
  for (const src of [WEB, WEB.replaceAll("\n", "\r\n")]) {
    const r = addWindowsPreset(src);
    assert.equal(r.changed, true);
    assert.ok(r.text.startsWith(src), "every old byte is still there");
    assert.equal(/(^|[^\r])\n/.test(r.text), !src.includes("\r\n"), "one kind of line ending");
    const added = resolveWindowsPreset(r.text).preset;
    assert.equal(added.index, 1);
    assert.equal(added.name, "Windows Desktop");
    assert.equal(added.keys.exclude_filter, "addons/gut/*,tests/*", "keeps test files out too");
    assert.equal(addWindowsPreset(r.text).changed, false, "a second run changes nothing");
  }
});

test("add: works with no file; never copies a filter that strips addons/; refuses a numbering gap", () => {
  const fresh = addWindowsPreset("");
  assert.match(fresh.text, /^\[preset\.0\]/);
  assert.equal(readPresets(fresh.text).length, 1);
  const broad = addWindowsPreset(WEB.replace("addons/gut/*", "addons/*"));
  assert.equal(broad.exclude, "");
  assert.equal(lintExportPresets(broad.text.slice(WEB.length - 8)).level, "ok");
  const gap = addWindowsPreset(WEB.replaceAll("preset.0", "preset.2"));
  assert.equal(gap.ok, false);
  assert.match(gap.reason, /numbered/);
});

test("resolve: by platform, not by name; more than one is never guessed", () => {
  assert.equal(resolveWindowsPreset(win("Steam")).preset.name, "Steam");
  assert.equal(resolveWindowsPreset(win("Steam") + win("Windows Desktop", 1)).preset.index, 1);
  assert.equal(
    resolveWindowsPreset(win("A") + win("B", 1, "runnable=true\n")).preset.name,
    "B",
    "Godot's own mark for the default preset",
  );
  const both = win("Windows Desktop") + win("Windows Release", 1);
  assert.equal(resolveWindowsPreset(both).preset.index, 0);
  assert.equal(resolveWindowsPreset(both, null, { release: true }).preset.index, 1);
  const two = resolveWindowsPreset(win("A") + win("B", 1));
  assert.equal(two.ok, false);
  assert.match(two.reason, /"A", "B"/);
  assert.equal(resolveWindowsPreset(win("A") + win("B", 1), "A").preset.name, "A");
  assert.match(resolveWindowsPreset(win("A"), "Z").reason, /no Windows preset named "Z"/);
  const none = resolveWindowsPreset(WEB);
  assert.equal(none.missing, true);
  assert.match(none.reason, /export-windows\.mjs --add-preset/);
});

test("template: exact Godot version and processor type; the reason names both", () => {
  const { preset } = resolveWindowsPreset(PRESET_TEXT);
  const have = (rel) => (p) => p.replaceAll("\\", "/") === `/t/${rel}`;
  const look = (rel, o = {}) =>
    windowsTemplate({
      mode: "release",
      preset,
      templatesDir: "/t",
      version: "4.8.stable",
      existsFn: have(rel),
      ...o,
    });
  assert.equal(look("4.8.stable/windows_release_x86_64.exe").ok, true);
  assert.equal(look("4.8.stable.mono/windows_release_x86_64.exe").ok, true, "the .NET build");
  for (const wrong of [
    "4.7.stable/windows_release_x86_64.exe",
    "4.8.stable/windows_debug_x86_64.exe",
    "4.8.stable/windows_release_arm64.exe",
    "4.8.stable/web_release.zip",
  ]) {
    const r = look(wrong);
    assert.equal(r.ok, false, wrong);
    assert.match(r.reason, /windows_release_x86_64\.exe for Godot 4\.8\.stable/);
  }
  assert.equal(
    look("5.1.beta2/windows_release_x86_64.exe", { version: "5.1.beta2" }).ok,
    true,
    "a Godot version nobody has tested yet is not refused",
  );
  const arm = resolveWindowsPreset(PRESET_TEXT.replace("x86_64", "arm64")).preset;
  assert.match(look("x", { preset: arm }).reason, /windows_release_arm64\.exe/);
  assert.match(look("x", { version: null }).reason, /version could not be read/);
});

test("template: a custom one in the preset replaces the official one, and must exist", () => {
  const text = `${PRESET_TEXT}custom_template/release="C:\\\\t\\\\mine.exe"\n`;
  const { preset } = resolveWindowsPreset(text);
  const seen = [];
  const args = { mode: "release", preset, templatesDir: "/t", version: "4.8.stable" };
  const r = windowsTemplate({ ...args, existsFn: (p) => seen.push(p) > 0 });
  assert.equal(r.custom, true);
  assert.match(seen[0], /C:\\t\\mine\.exe$/);
  assert.match(
    windowsTemplate({ ...args, existsFn: () => false }).reason,
    /custom_template\/release/,
  );
});
