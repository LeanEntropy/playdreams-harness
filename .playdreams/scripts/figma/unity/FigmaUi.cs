// Shared helper for the FigmaBuild_*.cs screen builders. Installed by figma-export-unity.mjs; do not edit.
// Editor-only: it builds a UGUI hierarchy through the Unity API and saves it as a prefab.
using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using TMPro;
using UnityEditor;
using UnityEngine;
using UnityEngine.UI;

public static class FigmaUi
{
    const string Mark = "figma:";

    // ---- hierarchy -------------------------------------------------------------------------

    public static RectTransform Canvas(string name, float width, float height)
    {
        if (TMP_Settings.instance == null)
            throw new InvalidOperationException("Import TMP Essentials first: Window > TextMeshPro > Import TMP Essential Resources.");
        var go = new GameObject(name, typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
        go.GetComponent<Canvas>().renderMode = RenderMode.ScreenSpaceOverlay;
        var scaler = go.GetComponent<CanvasScaler>();
        scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
        scaler.referenceResolution = new Vector2(width, height);
        scaler.screenMatchMode = CanvasScaler.ScreenMatchMode.MatchWidthOrHeight;
        scaler.matchWidthOrHeight = 0.5f;
        return (RectTransform)go.transform;
    }

    // Anchors and offsets are in Unity's space (y up); the exporter has already converted them.
    public static RectTransform Node(RectTransform parent, string name, Vector2 anchorMin, Vector2 anchorMax, Vector2 offsetMin, Vector2 offsetMax, Vector2 pivot)
    {
        var rt = (RectTransform)new GameObject(name, typeof(RectTransform)).transform;
        rt.SetParent(parent, false);
        rt.pivot = pivot;
        rt.anchorMin = anchorMin;
        rt.anchorMax = anchorMax;
        rt.offsetMin = offsetMin;
        rt.offsetMax = offsetMax;
        return rt;
    }

    public static void Turn(RectTransform rt, float degreesClockwise, bool flip)
    {
        rt.localRotation = Quaternion.Euler(0, 0, -degreesClockwise);
        if (flip) rt.localScale = new Vector3(1, -1, 1);
    }

    public static void Alpha(RectTransform rt, float alpha) => rt.gameObject.AddComponent<CanvasGroup>().alpha = alpha;

    // A rounded frame masks with its own shape; a plain one with its rectangle.
    public static void Clip(RectTransform rt, bool rounded)
    {
        if (rounded) rt.gameObject.AddComponent<Mask>().showMaskGraphic = true;
        else rt.gameObject.AddComponent<RectMask2D>();
    }

    // ---- auto-layout -----------------------------------------------------------------------

    public static void Flow(RectTransform rt, bool horizontal, float gap, int left, int right, int top, int bottom, TextAnchor align)
    {
        var g = horizontal ? (HorizontalOrVerticalLayoutGroup)rt.gameObject.AddComponent<HorizontalLayoutGroup>() : rt.gameObject.AddComponent<VerticalLayoutGroup>();
        g.padding = new RectOffset(left, right, top, bottom);
        g.spacing = gap;
        g.childAlignment = align;
        g.childControlWidth = g.childControlHeight = true;
        g.childForceExpandWidth = g.childForceExpandHeight = false;
    }

    public static void Hug(RectTransform rt, bool width, bool height)
    {
        var fit = rt.gameObject.AddComponent<ContentSizeFitter>();
        if (width) fit.horizontalFit = ContentSizeFitter.FitMode.PreferredSize;
        if (height) fit.verticalFit = ContentSizeFitter.FitMode.PreferredSize;
    }

    // Size inside an auto-layout parent; a negative value leaves that one unset.
    public static void Item(RectTransform rt, float minW, float minH, float prefW, float prefH, float flexW, float flexH)
    {
        var e = rt.gameObject.AddComponent<LayoutElement>();
        e.minWidth = minW;
        e.minHeight = minH;
        e.preferredWidth = prefW;
        e.preferredHeight = prefH;
        e.flexibleWidth = flexW;
        e.flexibleHeight = flexH;
    }

    public static void Float(RectTransform rt) => rt.gameObject.AddComponent<LayoutElement>().ignoreLayout = true;

    // ---- graphics --------------------------------------------------------------------------

    static Color Hex(string hex) => ColorUtility.TryParseHtmlString(hex, out var c) ? c : Color.magenta;

    static T Graphic<T>(RectTransform rt, Color color) where T : Graphic
    {
        var g = rt.gameObject.AddComponent<T>();
        g.color = color;
        g.raycastTarget = false; // plain artwork must not swallow taps meant for buttons
        return g;
    }

    public static void Box(RectTransform rt, string hex) => Graphic<Image>(rt, Hex(hex));

    // 9-slice baked by the exporter; border is left, bottom, right, top in design pixels.
    public static void Slice(RectTransform rt, string path, int scale, Vector4 border)
    {
        var img = Graphic<Image>(rt, Color.white);
        img.sprite = LoadSprite(path, scale, border);
        img.type = Image.Type.Sliced;
    }

    public static void Picture(RectTransform rt, string path, string fit, float alpha, float width, float height)
    {
        var tint = new Color(1, 1, 1, alpha);
        var sprite = LoadSprite(path, 1, Vector4.zero);
        var tex = sprite != null ? sprite.texture : null;
        if (fit == "FILL" && tex != null && Mathf.Abs((float)tex.width / tex.height - width / height) > 0.01f)
        {
            // Figma crops to fill; an Image cannot, a RawImage can show the centred part.
            var raw = Graphic<RawImage>(rt, tint);
            raw.texture = tex;
            var zoom = Mathf.Max(width / tex.width, height / tex.height);
            var part = new Vector2(width / (tex.width * zoom), height / (tex.height * zoom));
            raw.uvRect = new Rect((Vector2.one - part) / 2, part);
            return;
        }
        var img = Graphic<Image>(rt, tint);
        img.sprite = sprite;
        img.preserveAspect = fit == "FIT";
    }

    static Sprite LoadSprite(string path, int scale, Vector4 border)
    {
        if (AssetImporter.GetAtPath(path) is not TextureImporter importer)
        {
            Debug.LogWarning("[figma] missing picture " + path);
            return null;
        }
        border *= scale;
        var ppu = 100f * scale;
        if (importer.textureType != TextureImporterType.Sprite || importer.spriteBorder != border || !Mathf.Approximately(importer.spritePixelsPerUnit, ppu))
        {
            importer.textureType = TextureImporterType.Sprite;
            importer.spriteImportMode = SpriteImportMode.Single;
            importer.spriteBorder = border;
            importer.spritePixelsPerUnit = ppu;
            importer.mipmapEnabled = false;
            importer.alphaIsTransparency = true;
            importer.SaveAndReimport();
        }
        return AssetDatabase.LoadAssetAtPath<Sprite>(path);
    }

    // ---- text ------------------------------------------------------------------------------

    public static TextMeshProUGUI Text(RectTransform rt, string text, float size, string hex, TextAlignmentOptions align, string family, string style, bool wrap)
    {
        var t = Graphic<TextMeshProUGUI>(rt, Hex(hex));
        var font = FindFont(family, style);
        if (font != null) t.font = font;
        else Debug.LogWarning($"[figma] no TMP font asset for {family} {style}: using {t.font.name}. Create one from the .ttf and rebuild.");
        t.text = text;
        t.richText = false;
        t.fontSize = size;
        t.alignment = align;
        t.textWrappingMode = wrap ? TextWrappingModes.Normal : TextWrappingModes.NoWrap;
        return t;
    }

    static TMP_FontAsset FindFont(string family, string style)
    {
        static string Plain(string s) => new string(s.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray()).Replace("sdf", "");
        var all = AssetDatabase.FindAssets("t:TMP_FontAsset").Select(AssetDatabase.GUIDToAssetPath).OrderBy(p => p, StringComparer.Ordinal).ToArray();
        foreach (var want in new[] { Plain(family + style), Plain(family), Plain(family) + "regular" })
        {
            var hit = all.FirstOrDefault(p => Plain(Path.GetFileNameWithoutExtension(p)) == want);
            if (hit != null) return AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(hit);
        }
        return null;
    }

    // Outline (all outside the glyph) and hard shadow live in a material asset, widths in pixels.
    public static void TextLook(TextMeshProUGUI t, string folder, float outline, string outlineHex, float shadowX, float shadowY, string shadowHex)
    {
        var font = t.font;
        var unit = font.atlasPadding * t.fontSize / font.faceInfo.pointSize; // pixels per 1.0
        if (outline > unit || Mathf.Max(Mathf.Abs(shadowX), Mathf.Abs(shadowY)) > unit)
            Debug.LogWarning($"[figma] {t.name}: {font.name} has room for {unit:0.#} px of outline or shadow; use a font asset with more padding.");
        var key = Hash(Encoding.UTF8.GetBytes(FormattableString.Invariant($"{AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(font))}|{t.fontSize}|{outline}|{outlineHex}|{shadowX}|{shadowY}|{shadowHex}"))).Substring(0, 12);
        var path = $"{folder}/text_{key}.mat";
        var mat = AssetDatabase.LoadAssetAtPath<Material>(path);
        if (mat == null)
        {
            Directory.CreateDirectory(folder);
            mat = new Material(font.material);
            if (outline > 0)
            {
                // Width straddles the edge and dilate moves the edge out, so each takes half.
                var width = Mathf.Clamp01(outline / unit) / 2;
                mat.EnableKeyword("OUTLINE_ON");
                mat.SetColor("_OutlineColor", Hex(outlineHex));
                mat.SetFloat("_OutlineWidth", width);
                mat.SetFloat("_FaceDilate", width);
            }
            if (!string.IsNullOrEmpty(shadowHex))
            {
                mat.EnableKeyword("UNDERLAY_ON");
                mat.SetColor("_UnderlayColor", Hex(shadowHex));
                mat.SetFloat("_UnderlayOffsetX", Mathf.Clamp(shadowX / unit, -1, 1));
                mat.SetFloat("_UnderlayOffsetY", Mathf.Clamp(-shadowY / unit, -1, 1));
                mat.SetFloat("_UnderlayDilate", Mathf.Clamp01(outline / unit));
            }
            AssetDatabase.CreateAsset(mat, path);
        }
        t.fontSharedMaterial = mat;
    }

    // ---- saving ----------------------------------------------------------------------------

    static string Hash(byte[] bytes)
    {
        using var sha = SHA256.Create();
        return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }

    static string PrefabHash(string path) => Hash(Encoding.UTF8.GetBytes(File.ReadAllText(path).Replace("\r\n", "\n")));

    // The prefab's hash is kept in its .meta, so a prefab edited since the last build is recognised.
    public static bool Editable(string path, bool overwrite)
    {
        if (!File.Exists(path)) return true;
        if (AssetImporter.GetAtPath(path)?.userData == Mark + PrefabHash(path)) return true;
        if (!overwrite)
        {
            Debug.LogError($"[figma] {path} was edited since the last build (or not built by this tool). Nothing changed. Use the 'Rebuild' menu item to replace it (a backup is kept), or keep your edits in a prefab variant.");
            return false;
        }
        var backup = path.Replace(".prefab", $".backup-{DateTime.Now:yyyyMMddHHmmss}.prefab");
        if (!AssetDatabase.CopyAsset(path, backup)) throw new IOException("could not back up " + path);
        Debug.Log("[figma] backed up your version to " + backup);
        return true;
    }

    public static void Save(RectTransform canvas, string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        PrefabUtility.SaveAsPrefabAsset(canvas.gameObject, path, out var ok);
        if (!ok) throw new IOException("could not save " + path);
        var importer = AssetImporter.GetAtPath(path);
        importer.userData = Mark + PrefabHash(path);
        importer.SaveAndReimport();
        Debug.Log("[figma] built " + path);
    }
}
