// PlayDreams.MCP.Editor — owned, additive Unity-MCP acceleration helper (Phase 1 / Lever 4).
//
// Sibling to McpBatch (which is READ-ONLY). This one performs a SEQUENCE OF ASSET WRITE OPS and
// is the home of the Lever-4 convention: wrap bulk asset writes in
//     AssetDatabase.StartAssetEditing() / StopAssetEditing()   (try/FINALLY)
// with a SINGLE deferred AssetDatabase.Refresh() at the end — instead of one Refresh per op.
// The status quo (each native asset tool call ends in its own Refresh) pays N full project
// refreshes; this convention pays ONE. Same FILE-IN / FILE-OUT contract as McpBatch.
//
// Invoked from a 1-line script-execute body or by reflection-method-call:
//     PlayDreams.MCP.Editor.McpAssetBatch.RunAssetBatchFile(@"<in>.json", @"<out>.json");
//
// SAFETY: StopAssetEditing is in a FINALLY — a failing op can never leave the AssetDatabase
// stuck in the batched-editing state (which would freeze the editor). Every write/target path is
// passed through RequireAssetPath (see below) before any I/O happens.
//
// WRITE-GUARD (generalized from the original benchmark-only "Assets/_McpBenchTmp/ only" guard):
// every op's path must resolve UNDER the project's Assets/ folder — absolute paths and any
// ".."-bearing path are rejected outright, and a defense-in-depth full-path check confirms the
// resolved location is truly inside Assets/. The request envelope may additionally set a `root`
// field to scope every op's path to Assets/<root>/ (e.g. a caller-owned scratch folder); when
// `root` is omitted, any path under Assets/ is allowed. The guard is fail-closed: a rejected path
// is reported as a per-op error in the results envelope (never throws the whole batch).
//
// ROLLBACK: fully additive. Nothing upstream (package/relay/CLI/NuGet) is touched. Delete this
// .cs to remove. Mutating ops live HERE, kept out of McpBatch's read-only registry by design.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using Debug = UnityEngine.Debug;

namespace PlayDreams.MCP.Editor
{
    public static class McpAssetBatch
    {
        public const int SchemaVersion = 1;

        // ---- request DTOs (JsonUtility-friendly; unknown keys ignored) ----
        [Serializable]
        public class AssetBatchRequest
        {
            public int schemaVersion;
            // batched=true  => StartAssetEditing/StopAssetEditing + ONE deferred Refresh (Lever 4).
            // batched=false => status quo: a full AssetDatabase.Refresh() after EVERY write op.
            public bool batched;
            public bool continueOnError; // default false => stop on first failing op
            public bool bench;           // instrumentation toggle: OFF by default (zero overhead)
            // Optional additional write-guard scope: when set, every op's path must resolve under
            // Assets/<root>/ (in addition to the baseline "must be under Assets/" check below).
            // Omit to allow any path under Assets/.
            public string root;
            public AssetOp[] ops;
        }

        [Serializable]
        public class AssetOp
        {
            public string op;       // "ensure-folder" | "create-text" | "modify-text" |
                                    // "create-material" | "create-prefab" | "delete-folder"
            public string id;       // optional caller correlation id
            public string path;     // Assets/-rooted asset path
            public string content;  // text payload (create-text / modify-text)
        }

        // ---- entrypoint: file-in / file-out --------------------------------
        public static void RunAssetBatchFile(string inJsonPath, string outJsonPath)
        {
            string outJson;
            try
            {
                var req = JsonUtility.FromJson<AssetBatchRequest>(File.ReadAllText(inJsonPath));
                outJson = Run(req);
            }
            catch (Exception e)
            {
                outJson = "{\"schemaVersion\":" + SchemaVersion +
                          ",\"ok\":false,\"fatal\":" + Json.Str(e.GetType().Name + ": " + e.Message) +
                          ",\"results\":[]}";
            }
            File.WriteAllText(outJsonPath, outJson);
            Debug.Log("[MCPASSETBATCH] wrote " + outJsonPath); // a receipt, never an error: unity-validate counts errors
        }

        // Pure: request -> results JSON string. Wraps the op sequence in StartAssetEditing/
        // StopAssetEditing (try/FINALLY) + one deferred Refresh when req.batched; otherwise
        // Refreshes after every write op (the status quo this lever removes).
        public static string Run(AssetBatchRequest req)
        {
            var sb = new StringBuilder();
            sb.Append('{').Append("\"schemaVersion\":").Append(SchemaVersion);

            if (req == null || req.ops == null)
            {
                sb.Append(",\"ok\":false,\"error\":\"empty or unparseable request\",\"results\":[]}");
                return sb.ToString();
            }
            if (req.schemaVersion != 0 && req.schemaVersion != SchemaVersion)
            {
                sb.Append(",\"ok\":false,\"error\":")
                  .Append(Json.Str("unsupported schemaVersion " + req.schemaVersion))
                  .Append(",\"results\":[]}");
                return sb.ToString();
            }

            sb.Append(",\"batched\":").Append(req.batched ? "true" : "false");
            sb.Append(",\"count\":").Append(req.ops.Length);

            var results = new StringBuilder();
            int ok = 0, processed = 0;
            bool stopped = false;
            int stoppedAt = -1;
            var total = req.bench ? Stopwatch.StartNew() : null;
            var sw = req.bench ? new Stopwatch() : null;

            if (req.batched) AssetDatabase.StartAssetEditing();
            try
            {
                for (int i = 0; i < req.ops.Length; i++)
                {
                    var op = req.ops[i];
                    processed++;
                    if (sw != null) sw.Restart();
                    string entry = RunOne(op, req.batched, req.root);
                    if (sw != null)
                    {
                        sw.Stop();
                        entry = entry.Substring(0, entry.Length - 1) + ",\"ms\":" + sw.ElapsedMilliseconds + "}";
                    }
                    if (results.Length > 0) results.Append(',');
                    results.Append(entry);
                    if (entry.Contains("\"ok\":true")) ok++;
                    else if (!req.continueOnError) { stopped = true; stoppedAt = i; break; }
                }
            }
            finally
            {
                // CRITICAL: always pair StopAssetEditing, even on an exception, or the editor
                // stays frozen in the batched-editing state. The single deferred Refresh is the
                // whole point of the lever — it imports every queued write in one pass.
                if (req.batched)
                {
                    AssetDatabase.StopAssetEditing();
                    AssetDatabase.Refresh();
                }
            }

            if (total != null) { total.Stop(); sb.Append(",\"benchMs\":").Append(total.ElapsedMilliseconds); }
            sb.Append(",\"processed\":").Append(processed);
            sb.Append(",\"okCount\":").Append(ok);
            sb.Append(",\"ok\":").Append(ok == processed && !stopped ? "true" : "false");
            sb.Append(",\"stopped\":").Append(stopped ? "true" : "false");
            if (stopped) sb.Append(",\"stoppedAt\":").Append(stoppedAt);
            sb.Append(",\"results\":[").Append(results).Append("]}");
            return sb.ToString();
        }

        // Execute one asset write op. When !batched, performs a full Refresh after the write
        // (status quo). When batched, the write is queued and the caller does ONE Refresh.
        private static string RunOne(AssetOp op, bool batched, string root)
        {
            var sb = new StringBuilder();
            sb.Append('{').Append("\"op\":").Append(Json.Str(op != null ? op.op : null));
            if (op != null && !string.IsNullOrEmpty(op.id)) sb.Append(",\"id\":").Append(Json.Str(op.id));
            try
            {
                if (op == null || string.IsNullOrEmpty(op.op)) throw new Exception("missing 'op'");
                string detail;
                switch (op.op)
                {
                    case "ensure-folder":   detail = EnsureFolder(op.path, root); break;
                    case "create-text":     detail = CreateText(op, batched, root); break;
                    case "modify-text":     detail = ModifyText(op, batched, root); break;
                    case "create-material": detail = CreateMaterial(op, batched, root); break;
                    case "create-prefab":   detail = CreatePrefab(op, batched, root); break;
                    case "delete-folder":   detail = DeleteFolder(op.path, root); break;
                    default: throw new Exception("unknown op: " + op.op);
                }
                sb.Append(",\"ok\":true,\"path\":").Append(Json.Str(op.path));
                if (detail != null) sb.Append(",\"detail\":").Append(Json.Str(detail));
                sb.Append('}');
            }
            catch (Exception e)
            {
                sb.Append(",\"ok\":false,\"error\":").Append(Json.Str(e.GetType().Name + ": " + e.Message)).Append('}');
            }
            return sb.ToString();
        }

        // ---- op implementations -------------------------------------------
        private static string EnsureFolder(string assetPath, string root)
        {
            RequireAssetPath(assetPath, root);
            if (AssetDatabase.IsValidFolder(assetPath)) return "exists";
            var parts = assetPath.Split('/');
            string cur = parts[0]; // "Assets"
            for (int i = 1; i < parts.Length; i++)
            {
                string next = cur + "/" + parts[i];
                if (!AssetDatabase.IsValidFolder(next)) AssetDatabase.CreateFolder(cur, parts[i]);
                cur = next;
            }
            return "created";
        }

        private static string CreateText(AssetOp op, bool batched, string root)
        {
            RequireAssetPath(op.path, root);
            string abs = AbsPath(op.path);
            Directory.CreateDirectory(Path.GetDirectoryName(abs));
            File.WriteAllText(abs, op.content ?? string.Empty);
            if (!batched) AssetDatabase.Refresh(); // status quo: full refresh per write
            return "wrote " + (op.content == null ? 0 : op.content.Length) + " chars";
        }

        private static string ModifyText(AssetOp op, bool batched, string root)
        {
            RequireAssetPath(op.path, root);
            string abs = AbsPath(op.path);
            if (!File.Exists(abs)) throw new Exception("asset does not exist: " + op.path);
            File.AppendAllText(abs, op.content ?? "\n// modified");
            AssetDatabase.ImportAsset(op.path); // mark dirty so the (deferred) import picks it up
            if (!batched) AssetDatabase.Refresh();
            return "modified";
        }

        private static string CreateMaterial(AssetOp op, bool batched, string root)
        {
            RequireAssetPath(op.path, root);
            var shader = Shader.Find("Sprites/Default") ?? Shader.Find("Standard");
            var mat = new Material(shader);
            AssetDatabase.CreateAsset(mat, op.path);
            if (!batched) AssetDatabase.Refresh();
            return "material";
        }

        private static string CreatePrefab(AssetOp op, bool batched, string root)
        {
            RequireAssetPath(op.path, root);
            var go = new GameObject("McpAssetBatchTmp");
            try { PrefabUtility.SaveAsPrefabAsset(go, op.path); }
            finally { UnityEngine.Object.DestroyImmediate(go); }
            if (!batched) AssetDatabase.Refresh();
            return "prefab";
        }

        private static string DeleteFolder(string assetPath, string root)
        {
            RequireAssetPath(assetPath, root);
            if (!AssetDatabase.IsValidFolder(assetPath)) return "absent";
            if (!AssetDatabase.DeleteAsset(assetPath)) throw new Exception("DeleteAsset failed: " + assetPath);
            AssetDatabase.Refresh();
            return "deleted";
        }

        // ---- helpers -------------------------------------------------------
        // Write guard (generalized from the original benchmark-only Assets/_McpBenchTmp/-only
        // check): every path must be a project-relative path that resolves UNDER Assets/.
        // - Absolute/rooted paths are rejected outright.
        // - Any path segment equal to ".." is rejected outright (no partial escapes).
        // - Defense in depth: the fully-resolved on-disk path is re-checked against the
        //   project's actual Assets/ folder.
        // - When the request envelope sets `root`, the path is additionally required to be
        //   under Assets/<root>/ (a caller-chosen scratch scope); omitted `root` allows any
        //   path under Assets/. Fail-closed: any check that doesn't clearly pass throws, which
        //   RunOne turns into a per-op error — never aborts the rest of the batch.
        private static void RequireAssetPath(string assetPath, string root)
        {
            if (string.IsNullOrEmpty(assetPath)) throw new Exception("missing 'path'");
            if (Path.IsPathRooted(assetPath))
                throw new Exception("path must be a project-relative Assets/ path, not absolute: " + assetPath);

            string normalized = assetPath.Replace('\\', '/');
            foreach (var seg in normalized.Split('/'))
            {
                if (seg == "..") throw new Exception("path must not contain '..': " + assetPath);
            }
            if (normalized != "Assets" && !normalized.StartsWith("Assets/", StringComparison.Ordinal))
                throw new Exception("path must be under Assets/: " + assetPath);

            // Defense in depth: confirm the resolved absolute path is truly under the project's Assets/.
            string assetsRoot = Path.GetFullPath(Application.dataPath); // .../Assets, no trailing sep
            string projectRoot = Path.GetDirectoryName(assetsRoot);
            string resolved = Path.GetFullPath(Path.Combine(projectRoot, normalized));
            if (!resolved.StartsWith(assetsRoot, StringComparison.OrdinalIgnoreCase))
                throw new Exception("path resolves outside Assets/: " + assetPath);

            if (!string.IsNullOrEmpty(root))
            {
                string prefix = "Assets/" + root.Trim('/').Replace('\\', '/');
                bool underRoot = normalized == prefix || normalized.StartsWith(prefix + "/", StringComparison.Ordinal);
                if (!underRoot)
                    throw new Exception("path must be under " + prefix + "/ (scoped by request 'root'): " + assetPath);
            }
        }

        private static string AbsPath(string assetPath)
        {
            string root = Path.GetDirectoryName(Application.dataPath); // parent of .../Assets
            return Path.GetFullPath(Path.Combine(root, assetPath));
        }

        // Minimal correct JSON string encoder (the only escaping surface we own).
        private static class Json
        {
            public static string Str(string s)
            {
                if (s == null) return "null";
                var sb = new StringBuilder(s.Length + 2).Append('"');
                foreach (var ch in s)
                {
                    switch (ch)
                    {
                        case '"': sb.Append("\\\""); break;
                        case '\\': sb.Append("\\\\"); break;
                        case '\b': sb.Append("\\b"); break;
                        case '\f': sb.Append("\\f"); break;
                        case '\n': sb.Append("\\n"); break;
                        case '\r': sb.Append("\\r"); break;
                        case '\t': sb.Append("\\t"); break;
                        default:
                            if (ch < ' ') sb.Append("\\u").Append(((int)ch).ToString("x4"));
                            else sb.Append(ch);
                            break;
                    }
                }
                return sb.Append('"').ToString();
            }
        }
    }
}
