using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace PlayDreams.Characters.Editor
{
    /// <summary>
    /// Notices what a preview changed outside its own scene: the prefab's assets, by change count and,
    /// for materials and settings assets, by content; and the open scenes, by change state and object
    /// count. It cannot see static state, and it undoes nothing.
    /// </summary>
    sealed class CharacterPreviewWatch
    {
        readonly List<(Object asset, int count, string text)> assets = new List<(Object, int, string)>();
        readonly List<(Scene scene, string state)> scenes = new List<(Scene, string)>();

        public CharacterPreviewWatch(string prefab)
        {
            foreach (string path in AssetDatabase.GetDependencies(prefab, true))
            {
                if (path.EndsWith(".cs") || path.EndsWith(".unity")) continue;
                foreach (var asset in AssetDatabase.LoadAllAssetsAtPath(path))
                    if (asset) assets.Add((asset, EditorUtility.GetDirtyCount(asset), Text(asset)));
            }
            for (int i = 0; i < SceneManager.sceneCount; i++)
            {
                var scene = SceneManager.GetSceneAt(i);
                scenes.Add((scene, State(scene)));
            }
        }

        // A script's Material.SetFloat does not always raise the change count.
        static string Text(Object asset) =>
            asset is Material || asset is ScriptableObject ? EditorJsonUtility.ToJson(asset) : "";

        static string State(Scene scene)
        {
            if (!scene.isLoaded) return "closed";
            long count = 0;
            foreach (var root in scene.GetRootGameObjects())
                foreach (var part in root.GetComponentsInChildren<Component>(true))
                    if (part) count += 1 + EditorUtility.GetDirtyCount(part) + EditorUtility.GetDirtyCount(part.gameObject);
            return scene.isDirty + "/" + scene.rootCount + "/" + count;
        }

        /// <summary>What is different now, by name. Empty when nothing is.</summary>
        public string[] Changes()
        {
            var changed = new List<string>();
            foreach (var (asset, count, text) in assets)
                if (!asset) changed.Add("a removed asset");
                else if (EditorUtility.GetDirtyCount(asset) != count || Text(asset) != text)
                    changed.Add(asset.name + " (" + AssetDatabase.GetAssetPath(asset) + ")");
            foreach (var (scene, state) in scenes)
                if (State(scene) != state)
                    changed.Add("the open scene " + (string.IsNullOrEmpty(scene.name) ? "Untitled" : scene.name));
            return changed.Distinct().Take(8).ToArray();
        }
    }
}
