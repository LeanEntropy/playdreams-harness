using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using UnityEngine;

namespace PlayDreams.Characters
{
    // Sockets and loadouts of one published character (manifest v2). Setup adds one
    // "Socket_<socket>" child under each socket's bone with an "Offset" child at the bone-local
    // pos/quat; Apply puts each carried item under that Offset.
    [DisallowMultipleComponent]
    public sealed class CharacterLoadout : MonoBehaviour
    {
        static readonly Regex SocketName = new Regex(@"\A(?:[a-z][a-z0-9_]{0,31}|hand_R|hand_L)\z");
        static readonly string[] Modes = { "free", "carry", "reserved" };

        [Tooltip("Axis conversion of the imported model: glTFast mirrors X, FBX mirrors Z.")]
        public CharacterHeadOffset.Basis basis = CharacterHeadOffset.Basis.MirrorX;

        readonly Dictionary<string, Transform> offsets = new Dictionary<string, Transform>(StringComparer.Ordinal);
        readonly Dictionary<string, CharacterCatalog.Loadout> loadouts =
            new Dictionary<string, CharacterCatalog.Loadout>(StringComparer.Ordinal);
        readonly List<GameObject> sockets = new List<GameObject>();

        public string Current { get; private set; } = "";
        public event Action<string> Changed;

        public bool Setup(Transform skeletonRoot, CharacterCatalog.Entry entry)
        {
            Clear();
            if (!skeletonRoot || entry == null) return false;
            var specs = entry.sockets ?? Array.Empty<CharacterCatalog.Socket>();
            var bones = new Dictionary<string, Transform>(StringComparer.Ordinal);
            foreach (var spec in specs)
            {
                if (spec == null || spec.name == null || !SocketName.IsMatch(spec.name) || bones.ContainsKey(spec.name) ||
                    !Finite(spec.position) || !Finite(spec.rotation)) return false;
                var bone = spec.bone == null ? null : CharacterSpring.Find(skeletonRoot, spec.bone);
                if (!bone) return false;
                bones[spec.name] = bone;
            }
            foreach (var loadout in entry.loadouts ?? Array.Empty<CharacterCatalog.Loadout>())
                if (loadout?.name == null || loadouts.ContainsKey(loadout.name) || !Valid(loadout, bones))
                {
                    loadouts.Clear();
                    return false;
                }
                else loadouts[loadout.name] = loadout;

            foreach (var spec in specs) AddSocket(bones[spec.name], spec);
            if (!string.IsNullOrEmpty(entry.defaultLoadout) && loadouts.ContainsKey(entry.defaultLoadout))
                return Apply(entry.defaultLoadout);
            return true;
        }

        // Carry loadouts need every item resolved; otherwise nothing changes and Apply returns false.
        public bool Apply(string loadoutName)
        {
            if (loadoutName == null || !loadouts.TryGetValue(loadoutName, out var loadout)) return false;
            var items = loadout.mode == "carry" ? loadout.items : Array.Empty<CharacterCatalog.LoadoutItem>();
            foreach (var item in items)
                if (!item.prefab) return false;
            foreach (var offset in offsets.Values)
                for (int i = offset.childCount - 1; i >= 0; i--) Discard(offset.GetChild(i).gameObject);
            foreach (var item in items)
            {
                var placed = Instantiate(item.prefab, offsets[item.socket], false);
                placed.name = item.item;
            }
            Current = loadoutName;
            Changed?.Invoke(loadoutName);
            return true;
        }

        public Transform SocketOffset(string socket) =>
            socket != null && offsets.TryGetValue(socket, out var offset) ? offset : null;

        void AddSocket(Transform bone, CharacterCatalog.Socket spec)
        {
            var socket = new GameObject("Socket_" + spec.name);
            socket.transform.SetParent(bone, false);
            var offset = new GameObject("Offset").transform;
            offset.SetParent(socket.transform, false);
            offset.localPosition = CharacterCatalog.ToUnity(spec.position, basis);
            offset.localRotation = CharacterCatalog.ToUnity(spec.rotation, basis).normalized;
            sockets.Add(socket);
            offsets[spec.name] = offset;
        }

        static bool Valid(CharacterCatalog.Loadout loadout, Dictionary<string, Transform> bones)
        {
            if (Array.IndexOf(Modes, loadout.mode) < 0 || loadout.items == null) return false;
            var used = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in loadout.items)
                if (item?.socket == null || !bones.ContainsKey(item.socket) || !used.Add(item.socket) ||
                    string.IsNullOrEmpty(item.item) || string.IsNullOrEmpty(item.itemRev)) return false;
            return true;
        }

        static bool Finite(Vector3 v) => !float.IsNaN(v.x + v.y + v.z) && !float.IsInfinity(v.x + v.y + v.z);

        static bool Finite(Quaternion q) =>
            !float.IsNaN(q.x + q.y + q.z + q.w) && !float.IsInfinity(q.x + q.y + q.z + q.w) &&
            q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w > 1e-8f;

        static void Discard(GameObject target)
        {
            if (Application.isPlaying) Destroy(target);
            else DestroyImmediate(target);
        }

        void Clear()
        {
            foreach (var socket in sockets)
                if (socket) Discard(socket);
            sockets.Clear();
            offsets.Clear();
            loadouts.Clear();
            Current = "";
        }

        void OnDestroy() => Clear();
    }
}
