// PlayDreams.MCP.Editor — owned, additive Unity-MCP acceleration helper (Phase 1 / Lever 1).
//
// Generic FILE-IN / FILE-OUT batch executor: collapse N read ops into ONE script-execute
// round-trip (one Roslyn compile, one main-thread tick) instead of N separate tool calls.
// Invoked from a 1-line script-execute body:
//     PlayDreams.MCP.Editor.McpBatch.RunBatchFile(@"<in>.json", @"<out>.json");
// File-in/file-out avoids C#-string escaping and console-scraping entirely.
//
// ROLLBACK: fully additive. Disable by not calling RunBatchFile and (optionally) deleting
// this folder's .asmdef + .cs. Nothing upstream (package/relay/CLI/NuGet) is touched.
//
// ADD AN OP: add one entry to Registry in BuildRegistry() — an OpHandler with a Validate
// (args/target check, no side effects) and an Execute (returns a JSON object string). Keep
// ops READ-ONLY here; mutating ops belong in a later, explicitly-gated lever.

using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace PlayDreams.MCP.Editor
{
    public static class McpBatch
    {
        public const int SchemaVersion = 1;

        // ---- request DTOs (JsonUtility-friendly; unknown keys are ignored) ----
        [Serializable]
        public class BatchRequest
        {
            public int schemaVersion;
            public bool dryRun;          // validate ops without producing full results
            public bool continueOnError; // default false => stop on first failing op
            public bool bench;           // instrumentation toggle: OFF by default (zero overhead).
                                         // The Node wrapper sets this true only when MCPWRAP_BENCH=1,
                                         // adding per-op "ms" + top-level "benchMs" to the output.
            public BatchOp[] ops;
        }

        [Serializable]
        public class BatchOp
        {
            public string op;    // registered op name, e.g. "gameobject-get"
            public string id;    // optional caller correlation id
            public string path;  // hierarchy path (gameobject-get)
            public string field; // optional "ComponentType.member" selector (gameobject-get)
        }

        // ---- op handler contract ----
        private delegate string ValidateFn(BatchOp op); // returns null when valid, else error text
        private delegate string ExecuteFn(BatchOp op);  // returns a JSON object string

        private sealed class OpHandler
        {
            public ValidateFn Validate;
            public ExecuteFn Execute;
        }

        // ---- entrypoint ----------------------------------------------------
        public static void RunBatchFile(string inJsonPath, string outJsonPath)
        {
            string outJson;
            try
            {
                var raw = File.ReadAllText(inJsonPath);
                var req = JsonUtility.FromJson<BatchRequest>(raw);
                outJson = Run(req);
            }
            catch (Exception e)
            {
                outJson = "{\"schemaVersion\":" + SchemaVersion +
                          ",\"ok\":false,\"fatal\":" + Json.Str(e.GetType().Name + ": " + e.Message) +
                          ",\"results\":[]}";
            }
            File.WriteAllText(outJsonPath, outJson);
            Debug.Log("[MCPBATCH] wrote " + outJsonPath); // a receipt, never an error: unity-validate counts errors
        }

        // Pure: request -> results JSON string (unit-testable without files).
        public static string Run(BatchRequest req)
        {
            var registry = BuildRegistry();
            var sb = new StringBuilder();
            sb.Append('{');
            sb.Append("\"schemaVersion\":").Append(SchemaVersion);

            if (req == null || req.ops == null)
            {
                sb.Append(",\"ok\":false,\"error\":\"empty or unparseable request\",\"results\":[]}");
                return sb.ToString();
            }
            if (req.schemaVersion != 0 && req.schemaVersion != SchemaVersion)
            {
                sb.Append(",\"ok\":false,\"error\":")
                  .Append(Json.Str("unsupported schemaVersion " + req.schemaVersion + " (expected " + SchemaVersion + ")"))
                  .Append(",\"results\":[]}");
                return sb.ToString();
            }

            sb.Append(",\"dryRun\":").Append(req.dryRun ? "true" : "false");
            sb.Append(",\"count\":").Append(req.ops.Length);

            var results = new StringBuilder();
            int ok = 0, processed = 0;
            bool stopped = false;
            int stoppedAt = -1;
            // Instrumentation OFF by default: no Stopwatch is allocated unless req.bench.
            var sw = req.bench ? new System.Diagnostics.Stopwatch() : null;
            long benchMs = 0;

            for (int i = 0; i < req.ops.Length; i++)
            {
                var op = req.ops[i];
                processed++;
                if (sw != null) sw.Restart();
                string entry = RunOne(registry, op, req.dryRun);
                if (sw != null)
                {
                    sw.Stop();
                    benchMs += sw.ElapsedMilliseconds;
                    // entry always ends in '}'; splice per-op timing in before the close.
                    entry = entry.Substring(0, entry.Length - 1) + ",\"ms\":" + sw.ElapsedMilliseconds + "}";
                }
                if (results.Length > 0) results.Append(',');
                results.Append(entry);
                bool entryOk = entry.Contains("\"ok\":true");
                if (entryOk) ok++;
                else if (!req.continueOnError)
                {
                    stopped = true;
                    stoppedAt = i;
                    break;
                }
            }

            if (req.bench) sb.Append(",\"benchMs\":").Append(benchMs);
            sb.Append(",\"processed\":").Append(processed);
            sb.Append(",\"okCount\":").Append(ok);
            sb.Append(",\"ok\":").Append(ok == processed && !stopped ? "true" : "false");
            sb.Append(",\"stopped\":").Append(stopped ? "true" : "false");
            if (stopped) sb.Append(",\"stoppedAt\":").Append(stoppedAt);
            sb.Append(",\"results\":[").Append(results).Append("]}");
            return sb.ToString();
        }

        private static string RunOne(Dictionary<string, OpHandler> registry, BatchOp op, bool dryRun)
        {
            var sb = new StringBuilder();
            sb.Append('{');
            sb.Append("\"op\":").Append(Json.Str(op != null ? op.op : null));
            if (op != null && !string.IsNullOrEmpty(op.id)) sb.Append(",\"id\":").Append(Json.Str(op.id));

            if (op == null || string.IsNullOrEmpty(op.op) || !registry.TryGetValue(op.op, out var h))
            {
                sb.Append(",\"ok\":false,\"error\":").Append(Json.Str("unknown op")).Append('}');
                return sb.ToString();
            }
            try
            {
                var verr = h.Validate != null ? h.Validate(op) : null;
                if (verr != null)
                {
                    sb.Append(",\"ok\":false,\"error\":").Append(Json.Str(verr)).Append('}');
                    return sb.ToString();
                }
                if (dryRun)
                {
                    sb.Append(",\"ok\":true,\"validated\":true}");
                    return sb.ToString();
                }
                var result = h.Execute(op);
                sb.Append(",\"ok\":true,\"result\":").Append(result).Append('}');
                return sb.ToString();
            }
            catch (Exception e)
            {
                sb.Append(",\"ok\":false,\"error\":").Append(Json.Str(e.GetType().Name + ": " + e.Message)).Append('}');
                return sb.ToString();
            }
        }

        // ---- op registry ---------------------------------------------------
        private static Dictionary<string, OpHandler> BuildRegistry()
        {
            return new Dictionary<string, OpHandler>(StringComparer.Ordinal)
            {
                ["scene-roots"] = new OpHandler
                {
                    Validate = _ => null,
                    Execute = _ =>
                    {
                        var s = SceneManager.GetActiveScene();
                        var roots = s.GetRootGameObjects();
                        var sb = new StringBuilder();
                        sb.Append("{\"scene\":").Append(Json.Str(s.name));
                        sb.Append(",\"count\":").Append(roots.Length).Append(",\"roots\":[");
                        for (int i = 0; i < roots.Length; i++)
                        {
                            if (i > 0) sb.Append(',');
                            sb.Append(Json.Str(roots[i].name));
                        }
                        sb.Append("]}");
                        return sb.ToString();
                    },
                },
                ["gameobject-get"] = new OpHandler
                {
                    Validate = op =>
                    {
                        if (string.IsNullOrEmpty(op.path)) return "missing 'path'";
                        return Resolve(op.path) == null ? "gameobject not found: " + op.path : null;
                    },
                    Execute = op =>
                    {
                        var go = Resolve(op.path);
                        if (go == null) throw new Exception("gameobject not found: " + op.path);
                        var t = go.transform;
                        var comps = go.GetComponents<Component>();
                        var sb = new StringBuilder();
                        sb.Append("{\"name\":").Append(Json.Str(go.name));
                        sb.Append(",\"path\":").Append(Json.Str(op.path));
                        sb.Append(",\"activeSelf\":").Append(go.activeSelf ? "true" : "false");
                        sb.Append(",\"activeInHierarchy\":").Append(go.activeInHierarchy ? "true" : "false");
                        sb.Append(",\"childCount\":").Append(t.childCount);
                        sb.Append(",\"components\":[");
                        for (int i = 0; i < comps.Length; i++)
                        {
                            if (i > 0) sb.Append(',');
                            sb.Append(Json.Str(comps[i] != null ? comps[i].GetType().FullName : "<missing>"));
                        }
                        sb.Append(']');
                        if (!string.IsNullOrEmpty(op.field))
                            sb.Append(",\"fieldValue\":").Append(Json.Str(ReadField(comps, op.field)));
                        sb.Append('}');
                        return sb.ToString();
                    },
                },
            };
        }

        // ---- helpers -------------------------------------------------------
        // Resolve a "/"-separated hierarchy path in the active scene. Finds INACTIVE
        // objects too (Transform.Find traverses inactive children, unlike GameObject.Find).
        private static GameObject Resolve(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            int slash = path.IndexOf('/');
            string rootName = slash < 0 ? path : path.Substring(0, slash);
            string rest = slash < 0 ? null : path.Substring(slash + 1);
            foreach (var r in SceneManager.GetActiveScene().GetRootGameObjects())
            {
                if (r.name != rootName) continue;
                if (rest == null) return r;
                var child = r.transform.Find(rest);
                if (child != null) return child.gameObject;
            }
            return null;
        }

        // Read "ComponentType.member" via reflection (field or property), ToString'd.
        private static string ReadField(Component[] comps, string selector)
        {
            int dot = selector.LastIndexOf('.');
            if (dot <= 0) throw new Exception("field selector must be 'ComponentType.member': " + selector);
            string typeName = selector.Substring(0, dot);
            string member = selector.Substring(dot + 1);
            foreach (var c in comps)
            {
                if (c == null) continue;
                var ct = c.GetType();
                if (ct.Name != typeName && ct.FullName != typeName) continue;
                var f = ct.GetField(member, BindingFlags.Public | BindingFlags.Instance);
                if (f != null) return ToStr(f.GetValue(c));
                var p = ct.GetProperty(member, BindingFlags.Public | BindingFlags.Instance);
                if (p != null && p.CanRead) return ToStr(p.GetValue(c, null));
                throw new Exception("member not found: " + selector);
            }
            throw new Exception("component not found: " + typeName);
        }

        private static string ToStr(object v) => v == null ? "null" : v.ToString();

        // Minimal correct JSON string encoder (the only escaping surface we own).
        private static class Json
        {
            public static string Str(string s)
            {
                if (s == null) return "null";
                var sb = new StringBuilder(s.Length + 2);
                sb.Append('"');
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
                sb.Append('"');
                return sb.ToString();
            }
        }
    }
}
