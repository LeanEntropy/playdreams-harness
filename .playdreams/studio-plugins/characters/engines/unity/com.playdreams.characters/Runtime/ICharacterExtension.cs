namespace PlayDreams.Characters
{
    /// <summary>
    /// One effect of the game that has settings in the studio (Game look). Put it on a component of the
    /// character's prefab and pass it the values the importer put in the catalog:
    /// <c>effect.Apply(entry.ValuesJson(effect.ExtensionId), 0f)</c>.
    /// Change only this instance, with a MaterialPropertyBlock and never a shared material.
    /// </summary>
    public interface ICharacterExtension
    {
        /// <summary>The id in the extension's extension.json, such as "local-cloak-weather".</summary>
        string ExtensionId { get; }

        /// <summary>`valuesJson` is a flat JSON object that JsonUtility can read. `seconds` is the effect's time.</summary>
        void Apply(string valuesJson, float seconds);
    }
}
