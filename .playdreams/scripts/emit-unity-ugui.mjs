#!/usr/bin/env node
// emit-unity-ugui — DETERMINISTIC emitter: a resolved, engine-tailored ui-spec.json (from ui-resolve
// --engine unity --ui-system ugui) -> a Unity UGUI screen. Like the Figma->Unity path, we emit a C#
// EDITOR BUILDER (not raw prefab YAML — that needs invented fileIDs/GUIDs) that builds the hierarchy via
// the real Unity API and saves a prefab; the unity MCP import + unity-validate/unity-capture are the
// correctness net. We ALSO emit a runtime CONTROLLER MonoBehaviour that wires interactive elements
// BY NAME (= element id). Same spec in -> byte-identical C# out (golden-file testable).
//
// Contract: every GameObject NAME is the element id (so the controller finds + wires it); the emitter
// SCANS the spec for interactive elements and wires each — never depends on ui-diff-apply's needsHandler.
// UGUI limits: corner_radius/shadow need a sprite, so they're dropped here (note in _unity-ui-generation.md).
import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  sanitizeClassName,
  sanitizeCsharpString,
  sanitizeGdscriptIdentifier,
} from "./figma/figma-sanitize.mjs";
import { readJson } from "./paths.mjs";

const CONTAINER_TYPES = new Set([
  "VerticalLayoutGroup",
  "HorizontalLayoutGroup",
  "GridLayoutGroup",
  "ScrollRect",
]);
const TMP_ALIGN = { left: "Left", center: "Center", right: "Right" };
// node_type -> { component, the UnityEvent we wire, the screen-event suffix }. Defines "interactive".
const UGUI_SIGNALS = {
  Button: { comp: "Button", evt: "onClick", arg: false, sig: "pressed" },
  Toggle: { comp: "Toggle", evt: "onValueChanged", arg: true, sig: "toggled" },
  Slider: { comp: "Slider", evt: "onValueChanged", arg: true, sig: "changed" },
  TMP_InputField: { comp: "TMP_InputField", evt: "onSubmit", arg: true, sig: "submitted" },
  TMP_Dropdown: { comp: "TMP_Dropdown", evt: "onValueChanged", arg: true, sig: "changed" },
};

const cs = (x) => sanitizeCsharpString(String(x ?? ""));
const ident = (id) => sanitizeGdscriptIdentifier(id) || "n";
// C# float literal: ints pass (implicit widen), fractionals get an `f` suffix.
const f = (n) => {
  const x = Number(n) || 0;
  return Number.isInteger(x) ? `${x}f` : `${x}f`;
};

const colorOf = (el, spec) =>
  (el.color_key ? spec.palette?.[el.color_key] : el.style && spec.styles?.[el.style]?.bg_color) ??
  "";
const fontInfo = (el, spec) => {
  const role = el.font_key ? spec.typography?.[el.font_key] : null;
  return { size: el.font_size ?? role?.size ?? 0, font: role?.font ?? "" };
};

// Emit the C# statements that build one element (and its subtree) under parentVar.
function emitNode(el, parentVar, parentType, spec, ctr) {
  const i = ctr.n++;
  const v = `n${i}`;
  const type = el.node_type;
  const name = cs(el.id);
  const L = [`        var ${v} = Node(${parentVar}, "${name}");`];

  // layout
  if (el.anchor) {
    const [w, h] = el.min_size ?? [0, 0];
    L.push(
      `        Abs(${v}, ${f(el.anchor.offset_x ?? 0)}, ${f(el.anchor.offset_y ?? 0)}, ${f(w)}, ${f(h)});`,
    );
  } else if (CONTAINER_TYPES.has(parentType)) {
    const [w, h] = el.min_size ?? [0, 0];
    L.push(`        Layout(${v}, ${f(w)}, ${f(h)});`);
  } else {
    L.push(`        Stretch(${v});`);
  }

  // component by node_type
  if (type === "TextMeshProUGUI") {
    const { size, font } = fontInfo(el, spec);
    const align = TMP_ALIGN[el.h_align] ?? "Left";
    L.push(
      `        Txt(${v}, "${cs(el.text)}", ${size || 0}, "${cs(colorOf(el, spec) || (el.style && spec.styles?.[el.style]?.font_color) || "")}", TextAlignmentOptions.${align}, "${cs(font)}");`,
    );
  } else if (type === "Image") {
    if (el.asset) L.push(`        Sprite(${v}, "${cs(el.asset)}");`);
    else L.push(`        Img(${v}, "${cs(colorOf(el, spec))}");`);
  } else if (type === "Button") {
    L.push(`        Img(${v}, "${cs(colorOf(el, spec))}");`, `        Btn(${v});`);
    if (el.text != null) {
      const { size, font } = fontInfo(el, spec);
      const labelHex =
        (el.style && spec.styles?.[el.style]?.font_color) ||
        (el.color_key ? spec.palette?.[el.color_key] : "") ||
        "";
      const lv = `n${ctr.n++}`;
      L.push(`        var ${lv} = Node(${v}, "${name}_label"); Stretch(${lv});`);
      L.push(
        `        Txt(${lv}, "${cs(el.text)}", ${size || 0}, "${cs(labelHex)}", TextAlignmentOptions.Center, "${cs(font)}");`,
      );
    }
  } else if (type === "VerticalLayoutGroup") {
    L.push(`        VLayout(${v}, ${el.separation ?? 0});`);
  } else if (type === "HorizontalLayoutGroup") {
    L.push(`        HLayout(${v}, ${el.separation ?? 0});`);
  } else if (type === "GridLayoutGroup") {
    L.push(`        Grid(${v}, ${el.columns ?? 1});`);
  } else if (type === "ScrollRect") {
    L.push(`        ${v}.gameObject.AddComponent<ScrollRect>();`);
  } else if (UGUI_SIGNALS[type]) {
    L.push(`        ${v}.gameObject.AddComponent<${type}>();`);
  }

  for (const child of el.children ?? []) L.push(emitNode(child, v, type, spec, ctr));
  return L.join("\n");
}

// Collect interactive elements (tree order) — the controller wiring source.
function collectInteractive(elements, acc = []) {
  for (const e of elements ?? []) {
    if (UGUI_SIGNALS[e.node_type]) acc.push(e);
    collectInteractive(e.children, acc);
  }
  return acc;
}

// Resolved ui-spec -> { builder, controller } C# sources. Pure.
export function emitUnityUgui(spec) {
  const cls = sanitizeClassName(spec.screen) || "Screen";
  const screen = cs(spec.screen);
  const vw = spec.viewport?.width ?? 1080;
  const vh = spec.viewport?.height ?? 1920;
  const ctr = { n: 0 };
  const body = (spec.elements ?? [])
    .map((el) => emitNode(el, "root", "Canvas", spec, ctr))
    .join("\n");

  const builder = `// GENERATED by emit-unity-ugui.mjs -- do not hand-edit; re-emit from the ui-spec.
// UGUI builder for "${screen}". Run in the Unity editor via the unity MCP (menu or script-execute);
// idempotent (rebuilds the prefab). GameObject names == element ids so ${cls}Controller wires by name.
using UnityEngine;
using UnityEngine.UI;
using TMPro;
#if UNITY_EDITOR
using UnityEditor;
#endif

public static class Build_${cls}
{
#if UNITY_EDITOR
    [MenuItem("PlayDreams/UI/Build ${screen}")]
#endif
    public static void Build()
    {
        var go = new GameObject("${cls}", typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
        go.GetComponent<Canvas>().renderMode = RenderMode.ScreenSpaceOverlay;
        var scaler = go.GetComponent<CanvasScaler>();
        scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
        scaler.referenceResolution = new Vector2(${vw}, ${vh});
        go.AddComponent<${cls}Controller>();
        var root = (RectTransform)go.transform;

${body}

#if UNITY_EDITOR
        System.IO.Directory.CreateDirectory("Assets/UI/PlayDreams");
        PrefabUtility.SaveAsPrefabAsset(go, "Assets/UI/PlayDreams/${cls}.prefab");
        Object.DestroyImmediate(go);
        AssetDatabase.Refresh();
        Debug.Log("[playdreams-ui] built Assets/UI/PlayDreams/${cls}.prefab");
#endif
    }

    static RectTransform Node(Transform parent, string name)
    {
        var go = new GameObject(name, typeof(RectTransform));
        go.transform.SetParent(parent, false);
        var rt = (RectTransform)go.transform;
        rt.anchorMin = rt.anchorMax = rt.pivot = new Vector2(0, 1); // top-left origin
        return rt;
    }
    static void Abs(RectTransform rt, float x, float y, float w, float h)
    { rt.anchoredPosition = new Vector2(x, -y); rt.sizeDelta = new Vector2(w, h); }
    static void Stretch(RectTransform rt)
    { rt.anchorMin = new Vector2(0, 0); rt.anchorMax = new Vector2(1, 1); rt.pivot = new Vector2(0.5f, 0.5f); rt.offsetMin = Vector2.zero; rt.offsetMax = Vector2.zero; }
    static void Layout(RectTransform rt, float w, float h)
    { var le = rt.gameObject.AddComponent<LayoutElement>(); if (w > 0) le.preferredWidth = w; if (h > 0) le.preferredHeight = h; }
    static Image Img(RectTransform rt, string hex)
    { var img = rt.gameObject.AddComponent<Image>(); if (ColorUtility.TryParseHtmlString(hex, out var c)) img.color = c; return img; }
    static void Sprite(RectTransform rt, string path)
    {
        var img = rt.gameObject.AddComponent<Image>(); img.color = Color.white;
#if UNITY_EDITOR
        var sp = AssetDatabase.LoadAssetAtPath<Sprite>(path);
        if (sp != null) img.sprite = sp;
#endif
    }
    static void Btn(RectTransform rt) { rt.gameObject.AddComponent<Button>(); }
    static void VLayout(RectTransform rt, float spacing)
    { var g = rt.gameObject.AddComponent<VerticalLayoutGroup>(); g.spacing = spacing; g.childControlWidth = g.childControlHeight = true; }
    static void HLayout(RectTransform rt, float spacing)
    { var g = rt.gameObject.AddComponent<HorizontalLayoutGroup>(); g.spacing = spacing; g.childControlWidth = g.childControlHeight = true; }
    static void Grid(RectTransform rt, int cols)
    { var g = rt.gameObject.AddComponent<GridLayoutGroup>(); g.constraint = GridLayoutGroup.Constraint.FixedColumnCount; g.constraintCount = Mathf.Max(1, cols); }
    static void Txt(RectTransform rt, string text, int size, string hex, TextAlignmentOptions align, string fontPath)
    {
        var t = rt.gameObject.AddComponent<TextMeshProUGUI>();
        t.text = text; if (size > 0) t.fontSize = size; t.alignment = align; t.textWrappingMode = TextWrappingModes.NoWrap;
        if (ColorUtility.TryParseHtmlString(string.IsNullOrEmpty(hex) ? "#000000" : hex, out var c)) t.color = c;
#if UNITY_EDITOR
        if (!string.IsNullOrEmpty(fontPath)) { var fa = AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(fontPath); if (fa != null) t.font = fa; }
#endif
    }
}
`;

  return { builder, controller: emitUguiController(spec, cls) };
}

// Resolved ui-spec -> the runtime controller MonoBehaviour that wires interactive elements by NAME.
export function emitUguiController(spec, cls) {
  const interactive = collectInteractive(spec.elements);
  const evt = (el) => `${ident(el.id)}_${UGUI_SIGNALS[el.node_type].sig}`;
  const L = [
    "// GENERATED by emit-unity-ugui.mjs -- do not hand-edit; re-emit from the ui-spec.",
    `// Runtime controller for "${cs(spec.screen)}": exposes a C# event per interactive element and wires`,
    "// it BY NAME (= element id), so adding/removing elements never breaks behavior.",
    "using System;",
    "using UnityEngine;",
    "using UnityEngine.UI;",
    "using TMPro;",
    "",
    `public class ${cls}Controller : MonoBehaviour`,
    "{",
  ];
  for (const el of interactive) L.push(`    public event Action ${evt(el)};`);
  L.push("", "    void Awake()", "    {");
  if (!interactive.length) {
    L.push("    }");
  } else {
    for (const el of interactive) {
      const sig = UGUI_SIGNALS[el.node_type];
      const id = cs(el.id);
      const cv = ident(el.id);
      L.push(`        var ${cv} = Find("${id}")?.GetComponent<${sig.comp}>();`);
      const invoke = `${evt(el)}?.Invoke()`;
      const lambda = sig.arg ? `(_) => ${invoke}` : `() => ${invoke}`;
      L.push(`        if (${cv} != null) ${cv}.${sig.evt}.AddListener(${lambda});`);
    }
    L.push("    }");
  }
  L.push(
    "",
    "    Transform Find(string n) { return FindRec(transform, n); }",
    "    static Transform FindRec(Transform root, string n)",
    "    {",
    "        if (root.name == n) return root;",
    "        foreach (Transform c in root) { var r = FindRec(c, n); if (r != null) return r; }",
    "        return null;",
    "    }",
    "}",
    "",
  );
  return L.join("\n");
}

// --- CLI: emit-unity-ugui.mjs <spec.json> [--root <dir>] [--unity-dir <dir>] ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : d;
  };
  const specPath = argv.find((a) => !a.startsWith("--") && a.endsWith(".json"));
  if (!specPath) {
    console.error("usage: emit-unity-ugui.mjs <ui-spec.json> [--root <dir>] [--unity-dir <dir>]");
    process.exit(2);
  }
  const root = opt("--root", ".");
  let unityDir = opt("--unity-dir", null);
  if (unityDir == null) {
    try {
      const c = readJson(join(root, ".playdreams", "config.json"));
      unityDir = c.unityProjectDir || c.gameDir || ".";
    } catch {
      unityDir = ".";
    }
  }
  const spec = readJson(specPath);
  const cls = sanitizeClassName(spec.screen) || "Screen";
  const { builder, controller } = emitUnityUgui(spec);
  const unityRoot = join(root, unityDir);
  const builderPath = join(unityRoot, "Assets", "Editor", "PlayDreams", `Build_${cls}.cs`);
  const ctrlPath = join(unityRoot, "Assets", "UI", "PlayDreams", `${cls}Controller.cs`);
  mkdirSync(dirname(builderPath), { recursive: true });
  mkdirSync(dirname(ctrlPath), { recursive: true });
  writeFileSync(builderPath, builder);
  writeFileSync(ctrlPath, controller);
  console.log(`[emit-unity-ugui] wrote ${builderPath}`);
  console.log(`[emit-unity-ugui] wrote ${ctrlPath}`);
  console.log(
    `[emit-unity-ugui] in Unity (via the unity MCP): refresh assets, run menu 'PlayDreams/UI/Build ${spec.screen}', then unity-validate + unity-capture.`,
  );
}
