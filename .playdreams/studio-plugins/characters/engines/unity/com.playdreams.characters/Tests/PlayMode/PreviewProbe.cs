using System;
using UnityEngine;

namespace PlayDreams.Characters.Tests
{
    /// <summary>A game's effect for CharacterPreviewTests: one that follows the rules, and ways to break them.</summary>
    public sealed class PreviewProbe : MonoBehaviour, ICharacterExtension
    {
        public const string Id = "local-preview-probe";
        [Serializable] struct Values { public float tint; }
        public static string Mode = "";
        public static int Calls;

        public string ExtensionId => Id;

        public void Apply(string valuesJson, float seconds)
        {
            Calls++;
            float tint = JsonUtility.FromJson<Values>(valuesJson).tint;
            if (Mode == "throw") throw new InvalidOperationException("no cloak");
            if (Mode == "scene") new GameObject("Left behind");
            foreach (var renderer in GetComponentsInChildren<Renderer>())
            {
                if (Mode == "shared") renderer.sharedMaterial.SetFloat("_Tint", tint);
                var block = new MaterialPropertyBlock();
                block.SetFloat("_Tint", tint);
                renderer.SetPropertyBlock(block);
            }
        }
    }
}
