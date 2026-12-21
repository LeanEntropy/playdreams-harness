// PlayDreams art import rules — generated art imports with the right settings, no Inspector work.
// Installed by .playdreams/scripts/unity-art-import.mjs; edit playdreams-import-rules.json, not this
// file. Rules apply on a texture's FIRST import only, so builder scripts and Inspector edits are
// never overwritten; "PlayDreams/Art Import/Reapply Rules" reapplies to stale textures on demand.
// Ported from scenario-labs/skills skills/game-engines/unity/scenario-unity-pipeline-automation (MIT, (c) 2026 Scenario).
using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;

namespace PlayDreams.ArtImport
{
    [Serializable]
    public class ImportRule
    {
        public string match;
        public string textureType;
        public string spriteMode;
        public float pixelsPerUnit;
        public string filter;
        public string compression;
        public int maxSize;
        public bool mipmaps;
    }

    [Serializable]
    public class ImportRules
    {
        public int rulesVersion;
        public ImportRule[] rules;
    }

    public class PlayDreamsArtImport : AssetPostprocessor
    {
        public const int SupportedRulesVersion = 1;
        const string RulesPath = "Assets/PlayDreams/ArtImport/Editor/playdreams-import-rules.json";
        const string Stamp = "playdreams-import-rules:v";
        static bool s_force;

        static ImportRules Load()
        {
            if (!File.Exists(RulesPath)) return null;
            var rules = JsonUtility.FromJson<ImportRules>(File.ReadAllText(RulesPath));
            if (rules == null || rules.rules == null) return null;
            if (rules.rulesVersion > SupportedRulesVersion)
                Debug.LogWarning("[PlayDreams] import rules v" + rules.rulesVersion + " are newer than this importer (v" + SupportedRulesVersion + "): reinstall with unity-art-import.mjs");
            return rules;
        }

        public static Regex GlobToRegex(string glob)
        {
            var sb = new StringBuilder("^");
            for (int i = 0; i < glob.Length; i++)
            {
                char c = glob[i];
                if (c == '*' && i + 1 < glob.Length && glob[i + 1] == '*')
                {
                    bool slash = i + 2 < glob.Length && glob[i + 2] == '/';
                    sb.Append(slash ? "(?:.*/)?" : ".*");
                    i += slash ? 2 : 1;
                }
                else if (c == '*') sb.Append("[^/]*");
                else if (c == '?') sb.Append("[^/]");
                else sb.Append(Regex.Escape(c.ToString()));
            }
            return new Regex(sb.Append('$').ToString(), RegexOptions.IgnoreCase);
        }

        static ImportRule Find(ImportRules rules, string path)
        {
            string p = path.Replace('\\', '/');
            foreach (var r in rules.rules)
                if (!string.IsNullOrEmpty(r.match) && GlobToRegex(r.match).IsMatch(p)) return r;
            return null;
        }

        void OnPreprocessTexture()
        {
            var rules = Load();
            if (rules == null) return;
            var importer = (TextureImporter)assetImporter;
            if (!s_force && !importer.importSettingsMissing) return;
            var rule = Find(rules, assetPath);
            if (rule == null) return;
            Apply(importer, rule);
            importer.userData = Stamp + rules.rulesVersion;
        }

        static void Apply(TextureImporter ti, ImportRule r)
        {
            if (r.textureType == "Sprite") ti.textureType = TextureImporterType.Sprite;
            else if (r.textureType == "Default") ti.textureType = TextureImporterType.Default;
            if (r.spriteMode == "Single") ti.spriteImportMode = SpriteImportMode.Single;
            else if (r.spriteMode == "Multiple") ti.spriteImportMode = SpriteImportMode.Multiple;
            if (r.pixelsPerUnit > 0) ti.spritePixelsPerUnit = r.pixelsPerUnit;
            if (r.filter == "Point") ti.filterMode = FilterMode.Point;
            else if (r.filter == "Bilinear") ti.filterMode = FilterMode.Bilinear;
            else if (r.filter == "Trilinear") ti.filterMode = FilterMode.Trilinear;
            if (r.compression == "Uncompressed") ti.textureCompression = TextureImporterCompression.Uncompressed;
            else if (r.compression == "LowQuality") ti.textureCompression = TextureImporterCompression.CompressedLQ;
            else if (r.compression == "Normal") ti.textureCompression = TextureImporterCompression.Compressed;
            else if (r.compression == "HighQuality") ti.textureCompression = TextureImporterCompression.CompressedHQ;
            if (r.maxSize > 0) ti.maxTextureSize = r.maxSize;
            ti.mipmapEnabled = r.mipmaps;
            if (ti.textureType == TextureImporterType.Sprite) ti.alphaIsTransparency = true;
        }

        [MenuItem("PlayDreams/Art Import/Reapply Rules")]
        public static void Reapply()
        {
            var rules = Load();
            if (rules == null) { Debug.LogWarning("[PlayDreams] no import rules at " + RulesPath); return; }
            string stamp = Stamp + rules.rulesVersion;
            int count = 0;
            s_force = true;
            try
            {
                foreach (var guid in AssetDatabase.FindAssets("t:Texture2D", new[] { "Assets" }))
                {
                    string path = AssetDatabase.GUIDToAssetPath(guid);
                    var importer = AssetImporter.GetAtPath(path) as TextureImporter;
                    if (importer == null || importer.userData == stamp || Find(rules, path) == null) continue;
                    AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceUpdate);
                    count++;
                }
            }
            finally { s_force = false; }
            Debug.Log("[PlayDreams] reapplied import rules v" + rules.rulesVersion + " to " + count + " texture(s)");
        }
    }
}
