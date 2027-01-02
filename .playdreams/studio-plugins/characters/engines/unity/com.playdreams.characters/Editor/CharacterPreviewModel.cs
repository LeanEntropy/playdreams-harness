using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;

namespace PlayDreams.Characters.Editor
{
    /// <summary>The published character model behind a prefab's meshes: which file, which clips, which axes.</summary>
    sealed class CharacterPreviewModel
    {
        // <export folder>/<id>/<id>.<sha256>.glb, or the .fbx beside it. Carried items sit in items/.
        static readonly Regex Published =
            new Regex(@"/([a-z][a-z0-9-]{0,47})/\1\.([a-f0-9]{64})\.(glb|fbx)\z");
        static readonly Dictionary<string, (long ticks, bool same)> Checked = new Dictionary<string, (long, bool)>();

        /// <summary>The GLB's SHA-256, or "" when the meshes do not come from one published model.</summary>
        public string Digest { get; private set; } = "";
        public string Path { get; private set; } = "";
        public GameObject Root { get; private set; }

        public static CharacterPreviewModel Find(GameObject instance)
        {
            var found = new Dictionary<string, Renderer>();
            foreach (var renderer in instance.GetComponentsInChildren<Renderer>(true))
            {
                UnityEngine.Object mesh = renderer is SkinnedMeshRenderer skinned ? skinned.sharedMesh
                    : renderer.TryGetComponent<MeshFilter>(out var filter) ? filter.sharedMesh : null;
                string path = mesh ? AssetDatabase.GetAssetPath(mesh) : "";
                if (Published.IsMatch(path) && !found.ContainsKey(path)) found[path] = renderer;
            }
            var model = new CharacterPreviewModel { Root = instance };
            if (found.Count != 1) return model;
            var (file, first) = (found.Keys.First(), found.Values.First());
            model.Path = file;
            string digest = Published.Match(file).Groups[2].Value;
            if (Same(file, digest)) model.Digest = digest;
            // A nested model keeps its own root. An unpacked one is found by what plays its clips.
            var nested = PrefabUtility.GetNearestPrefabInstanceRoot(first.gameObject);
            if (nested && nested != instance && nested.transform.IsChildOf(instance.transform)) model.Root = nested;
            else
                for (var at = first.transform; at; at = at.parent)
                    if (at.GetComponent<Animator>() || at.GetComponent<Animation>()) { model.Root = at.gameObject; break; }
            return model;
        }

        // The name must also be true: a changed file under the old name is not that revision.
        static bool Same(string path, string digest)
        {
            if (path.EndsWith(".fbx", StringComparison.Ordinal)) return true; // named after its GLB
            long ticks = File.GetLastWriteTimeUtc(path).Ticks;
            if (Checked.TryGetValue(path, out var known) && known.ticks == ticks) return known.same;
            using (var stream = File.OpenRead(path))
            using (var hash = SHA256.Create())
            {
                bool same = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() == digest;
                Checked[path] = (ticks, same);
                return same;
            }
        }

        public AnimationClip Clip(string name, GameObject instance)
        {
            var own = Path == "" ? Enumerable.Empty<AnimationClip>()
                : AssetDatabase.LoadAllAssetsAtPath(Path).OfType<AnimationClip>();
            return own.Concat(AnimationUtility.GetAnimationClips(instance)).FirstOrDefault(c => c && c.name == name);
        }

        // glTFast mirrors X, the FBX import mirrors Z (CharacterCatalog.ToUnity).
        Vector3 Axes(Vector3 v) => CharacterCatalog.ToUnity(v, Path.EndsWith(".fbx", StringComparison.Ordinal)
            ? CharacterHeadOffset.Basis.MirrorZ : CharacterHeadOffset.Basis.MirrorX);
        public Vector3 ToWorld(Vector3 studio) => Root.transform.TransformPoint(Axes(studio));
        public Vector3 ToWorldDirection(Vector3 studio) => Root.transform.TransformDirection(Axes(studio)).normalized;
    }
}
