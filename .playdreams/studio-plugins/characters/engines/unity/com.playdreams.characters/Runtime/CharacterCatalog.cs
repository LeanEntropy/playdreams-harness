using UnityEngine;

namespace PlayDreams.Characters
{
    public sealed class CharacterCatalog : ScriptableObject
    {
        [System.Serializable]
        public sealed class Entry
        {
            public string id, revision, outfitRevision, sha256;
            public string[] clips;
            public GameObject prefab;
            public CharacterEyeAtlas.Binding eyeAtlas;
            public CharacterHeadOffset.Binding headOffset;

            // Manifest v2 (all optional; empty on a v1 manifest). Values stay in glTF axes.
            public Socket[] sockets;
            public Loadout[] loadouts;
            public string defaultLoadout;
            public Spring[] springs;
            public FaceClip[] faceClips;
            public FileRef eyeAtlasFile;
            public HeadOffsetRef headOffsetRef;
            public ExtensionValues[] extensions;

            /// <summary>The saved settings of one game effect as a JSON object, or null when none were published.</summary>
            public string ValuesJson(string extensionId)
            {
                foreach (var extension in extensions ?? System.Array.Empty<ExtensionValues>())
                    if (extension.id == extensionId) return extension.valuesJson;
                return null;
            }
        }

        // Bone-local socket, metres, glTF axes.
        [System.Serializable]
        public sealed class Socket
        {
            public string name, bone;
            public Vector3 position;
            public Quaternion rotation;
        }

        [System.Serializable]
        public sealed class LoadoutItem
        {
            public string socket, item, itemRev;
            // The item's imported model; set by the importer only when manifest items[item].rev == itemRev.
            public GameObject prefab;
        }

        [System.Serializable]
        public sealed class Loadout
        {
            public string name, mode;
            public LoadoutItem[] items;
        }

        [System.Serializable]
        public sealed class SpringCollider
        {
            public string bone;
            public float radius;
            public Vector3 offset;
        }

        [System.Serializable]
        public sealed class Spring
        {
            public string[] chain;
            public float stiffness, damping, radius;
            public Vector3 gravity;
            public SpringCollider[] colliders;
        }

        [System.Serializable]
        public sealed class FaceClip
        {
            public string name, path, sha256;
            public float dur;
        }

        [System.Serializable]
        public sealed class FileRef
        {
            public string path, sha256;
        }

        [System.Serializable]
        public sealed class HeadOffsetRef
        {
            public string take, joint;
        }

        // The settings of the game's own effects (Game look in the studio); see ICharacterExtension.
        [System.Serializable]
        public sealed class ExtensionValues
        {
            public string id, valuesJson;
        }

        public Entry[] characters;

        // glTF axes to Unity axes. glTFast mirrors X; FBX imports mirror Z.
        public static Vector3 ToUnity(Vector3 v, CharacterHeadOffset.Basis basis) =>
            basis == CharacterHeadOffset.Basis.MirrorX ? new Vector3(-v.x, v.y, v.z) : new Vector3(v.x, v.y, -v.z);

        public static Quaternion ToUnity(Quaternion q, CharacterHeadOffset.Basis basis) =>
            basis == CharacterHeadOffset.Basis.MirrorX
                ? new Quaternion(q.x, -q.y, -q.z, q.w)
                : new Quaternion(-q.x, -q.y, q.z, q.w);
    }
}
