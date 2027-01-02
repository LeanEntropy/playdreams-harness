using System;
using PlayDreams.Characters;
using UnityEngine;

// An effect of this game with settings in the PlayDreams studio (Game look). Put it on the character's
// prefab, whose materials use a shader of this game with the properties named below. This is a starting
// shape: rename the properties to the ones in your shader, and keep Values the same as the fields in
// extension.json.
//
// The studio's preview runs this same code in the open editor. So change only this instance, through the
// property block. Never touch sharedMaterial, an asset, static state or the scene.
public sealed class __CLASS__ : MonoBehaviour, ICharacterExtension
{
    static readonly int Strength = Shader.PropertyToID("_Strength");
    // The shader reads this and not Unity's own clock, so a picture at 0.5 s always looks the same.
    static readonly int EffectTime = Shader.PropertyToID("_EffectTime");

    [Serializable]
    struct Values
    {
        public float strength;
    }

    public string ExtensionId => "__ID__";

    // The game calls this too, when it spawns the character and when the look changes:
    //   effect.Apply(entry.ValuesJson(effect.ExtensionId), Time.time);
    // `entry` is the character in the CharacterCatalog. ValuesJson is null when nothing was published.
    public void Apply(string valuesJson, float seconds)
    {
        var values = string.IsNullOrEmpty(valuesJson) ? default : JsonUtility.FromJson<Values>(valuesJson);
        var block = new MaterialPropertyBlock();
        foreach (var target in GetComponentsInChildren<Renderer>(true))
        {
            target.GetPropertyBlock(block);
            block.SetFloat(Strength, values.strength);
            block.SetFloat(EffectTime, seconds);
            target.SetPropertyBlock(block);
        }
    }
}
