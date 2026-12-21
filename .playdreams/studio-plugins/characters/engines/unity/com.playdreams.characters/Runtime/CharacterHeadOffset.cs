using System;
using UnityEngine;

namespace PlayDreams.Characters
{
    public sealed class CharacterHeadOffset : MonoBehaviour
    {
        [Serializable]
        public sealed class Binding
        {
            public string take;
            public int node;
            public Quaternion[] frames;
        }

        public enum Basis { MirrorX, MirrorZ }

        Transform joint;
        Quaternion[] rotations;
        Quaternion body;
        bool applied;

        public bool Bind(Binding track, string take, int node, Transform target, Basis basis)
        {
            Restore();
            joint = null;
            if (track == null || track.take != take || track.node != node ||
                !target || !target.IsChildOf(transform) || track.frames == null ||
                track.frames.Length < 2 || (basis != Basis.MirrorX && basis != Basis.MirrorZ))
                return false;

            // Reflect the rotation axis as an axial vector. Keep catalog samples in glTF axes.
            rotations = new Quaternion[track.frames.Length];
            for (int i = 0; i < rotations.Length; i++)
            {
                var q = track.frames[i];
                rotations[i] = basis == Basis.MirrorX
                    ? new Quaternion(q.x, -q.y, -q.z, q.w)
                    : new Quaternion(-q.x, -q.y, q.z, q.w);
            }
            joint = target;
            return true;
        }

        public void Seek(float seconds, Action evaluateBody = null)
        {
            if (!joint || !isActiveAndEnabled) return;
            Restore();
            evaluateBody?.Invoke();
            body = joint.localRotation;
            int last = rotations.Length - 1;
            float frame = Mathf.Clamp(seconds * 100f, 0f, last);
            int i = Mathf.FloorToInt(frame);
            var offset = Quaternion.Slerp(rotations[i], rotations[Math.Min(i + 1, last)], frame - i);
            joint.localRotation = (body * offset).normalized;
            applied = true;
        }

        public void Restore()
        {
            if (applied && joint) joint.localRotation = body;
            applied = false;
        }

        void OnDisable() => Restore();
    }
}
