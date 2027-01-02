using System;
using System.Collections.Generic;
using UnityEngine;

namespace PlayDreams.Characters
{
    // Port of the studio solver (client/spring.js strandSpring): fixed 120 Hz substeps, the same
    // parameters and the same integration order. Each joint's local +Y runs along its segment.
    // Math runs in doubles with three.js's formulas; Transforms carry the pose in floats.
    [DisallowMultipleComponent]
    public sealed class CharacterSpring : MonoBehaviour
    {
        [Serializable]
        public sealed class Sphere
        {
            public string bone;
            public float[] offset;
            public float radius;
        }

        [Serializable]
        public sealed class Settings
        {
            public string[] joints;
            public float[] lengths;
            public float stiffness;
            public float damping;
            public float gravity;
            public float strandRadius;
            public Sphere[] colliders;
            // Optional world gravity vector (m/s^2, Unity axes). Unset: (0, -gravity, 0).
            public float[] gravityVector;
        }

        public const double SubstepSeconds = 1.0 / 120.0;

        public string revision;
        public string parent;
        public string glb;
        public Settings settings;
        // Manifest v2 springs, one solver chain each. Empty: the single preview `settings`.
        public Settings[] chains;
        [Tooltip("Step in LateUpdate with Time.deltaTime. Off: call Step yourself after animation.")]
        public bool autoStep = true;

        Solver[] solvers = Array.Empty<Solver>();
        double clock;
        bool cut;

        public bool Bound => solvers.Length > 0;
        public int ChainCount => solvers.Length;

        // Resolve every chain under this transform, record the rest pose and settle (spring.js init).
        public bool Bind()
        {
            Restore();
            solvers = Array.Empty<Solver>();
            var list = chains != null && chains.Length > 0 ? chains : settings != null ? new[] { settings } : null;
            if (list == null) return false;
            var built = new List<Solver>();
            foreach (var chain in list)
            {
                var solver = Solver.Create(transform, chain);
                if (solver == null) return false;
                built.Add(solver);
            }
            solvers = built.ToArray();
            clock = 0;
            cut = false;
            foreach (var solver in solvers) solver.Init();
            return true;
        }

        // Advance by dt seconds of animation time in fixed 1/120 s substeps.
        public void Step(float dt)
        {
            if (!Bound || float.IsNaN(dt) || dt <= 0) return;
            clock += dt;
            while (clock >= SubstepSeconds - 1e-9)
            {
                clock -= SubstepSeconds;
                foreach (var solver in solvers) solver.Advance(SubstepSeconds, cut);
                cut = false;
            }
        }

        // The next substep carries tips across a clip cut so the jump adds no velocity.
        public void Cut() => cut = true;

        // End tip minus the rest tip of chain `chain`, world metres, at the last substep.
        public Vector3 TipOffset(int chain) =>
            chain >= 0 && chain < solvers.Length ? solvers[chain].Offset : Vector3.zero;

        public void Restore()
        {
            foreach (var solver in solvers) solver.Restore();
        }

        void LateUpdate()
        {
            if (autoStep) Step(Time.deltaTime);
        }

        void OnDisable() => Restore();

        // A manifest v2 spring in Unity axes. Lengths come from the bound pose: each joint reaches
        // the next chain bone; the last reaches its first child, else repeats the previous length.
        public static Settings FromManifest(Transform root, CharacterCatalog.Spring spring,
            CharacterHeadOffset.Basis basis)
        {
            if (!root || spring?.chain == null || spring.chain.Length < 2) return null;
            var bones = new Transform[spring.chain.Length];
            for (int i = 0; i < bones.Length; i++)
            {
                bones[i] = Find(root, spring.chain[i]);
                if (!bones[i] || (i > 0 && (bones[i] == bones[i - 1] || !bones[i].IsChildOf(bones[i - 1]))))
                    return null;
            }
            var lengths = new float[bones.Length];
            for (int i = 0; i < bones.Length - 1; i++)
                lengths[i] = Vector3.Distance(bones[i].position, bones[i + 1].position);
            var last = bones[bones.Length - 1];
            lengths[lengths.Length - 1] = last.childCount > 0
                ? Vector3.Distance(last.position, last.GetChild(0).position)
                : lengths[lengths.Length - 2];
            var g = CharacterCatalog.ToUnity(spring.gravity, basis);
            var spheres = new Sphere[spring.colliders?.Length ?? 0];
            for (int i = 0; i < spheres.Length; i++)
            {
                var c = spring.colliders[i];
                var o = CharacterCatalog.ToUnity(c.offset, basis);
                spheres[i] = new Sphere { bone = c.bone, radius = c.radius, offset = new[] { o.x, o.y, o.z } };
            }
            return new Settings {
                joints = (string[])spring.chain.Clone(), lengths = lengths, stiffness = spring.stiffness,
                damping = spring.damping, gravity = g.magnitude, strandRadius = spring.radius,
                colliders = spheres, gravityVector = new[] { g.x, g.y, g.z }
            };
        }

        // Depth-first, first match: the same order as three's getObjectByName.
        public static Transform Find(Transform root, string name)
        {
            if (root.name == name) return root;
            for (int i = 0; i < root.childCount; i++)
            {
                var hit = Find(root.GetChild(i), name);
                if (hit) return hit;
            }
            return null;
        }

        struct D3
        {
            public double x, y, z;
            public D3(double x, double y, double z) { this.x = x; this.y = y; this.z = z; }
            public static D3 Of(Vector3 v) => new D3(v.x, v.y, v.z);
            public static D3 operator +(D3 a, D3 b) => new D3(a.x + b.x, a.y + b.y, a.z + b.z);
            public static D3 operator -(D3 a, D3 b) => new D3(a.x - b.x, a.y - b.y, a.z - b.z);
            public static D3 operator *(D3 a, double s) => new D3(a.x * s, a.y * s, a.z * s);
            public double Dot(D3 v) => x * v.x + y * v.y + z * v.z;
            public double LengthSq => x * x + y * y + z * z;
            public double Length => Math.Sqrt(x * x + y * y + z * z);
            public D3 Normalized { get { double l = Length; return this * (1 / (l == 0 ? 1 : l)); } }
            public D3 Lerp(D3 v, double a) => new D3(x + (v.x - x) * a, y + (v.y - y) * a, z + (v.z - z) * a);
            public D3 Rotate(DQ q)
            {
                double tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
                return new D3(x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz,
                    z + q.w * tz + q.x * ty - q.y * tx);
            }
            public Vector3 ToVector3() => new Vector3((float)x, (float)y, (float)z);
        }

        struct DQ
        {
            public double x, y, z, w;
            public DQ(double x, double y, double z, double w) { this.x = x; this.y = y; this.z = z; this.w = w; }
            public static readonly DQ Identity = new DQ(0, 0, 0, 1);
            public static DQ Of(Quaternion q) => new DQ(q.x, q.y, q.z, q.w);
            public Quaternion ToQuaternion() => new Quaternion((float)x, (float)y, (float)z, (float)w);
            public DQ Conjugate => new DQ(-x, -y, -z, w);
            public double Dot(DQ q) => x * q.x + y * q.y + z * q.z + w * q.w;
            public static DQ operator *(DQ a, DQ b) => new DQ(
                a.x * b.w + a.w * b.x + a.y * b.z - a.z * b.y, a.y * b.w + a.w * b.y + a.z * b.x - a.x * b.z,
                a.z * b.w + a.w * b.z + a.x * b.y - a.y * b.x, a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
            public DQ Normalized
            {
                get
                {
                    double l = Math.Sqrt(Dot(this));
                    if (l == 0) return Identity;
                    l = 1 / l;
                    return new DQ(x * l, y * l, z * l, w * l);
                }
            }
            public static DQ FromUnitVectors(D3 f, D3 t)
            {
                double r = f.Dot(t) + 1;
                if (r < 1e-8)
                    return (Math.Abs(f.x) > Math.Abs(f.z) ? new DQ(-f.y, f.x, 0, 0) : new DQ(0, -f.z, f.y, 0)).Normalized;
                return new DQ(f.y * t.z - f.z * t.y, f.z * t.x - f.x * t.z, f.x * t.y - f.y * t.x, r).Normalized;
            }
            public double AngleTo(DQ q) => 2 * Math.Acos(Math.Abs(Math.Max(-1, Math.Min(1, Dot(q)))));
            public DQ Slerp(DQ b, double t)
            {
                double dot = Dot(b);
                if (dot < 0) { b = new DQ(-b.x, -b.y, -b.z, -b.w); dot = -dot; }
                double s = 1 - t;
                if (dot < 0.9995)
                {
                    double theta = Math.Acos(dot), sin = Math.Sin(theta);
                    s = Math.Sin(s * theta) / sin;
                    t = Math.Sin(t * theta) / sin;
                    return new DQ(x * s + b.x * t, y * s + b.y * t, z * s + b.z * t, w * s + b.w * t);
                }
                return new DQ(x * s + b.x * t, y * s + b.y * t, z * s + b.z * t, w * s + b.w * t).Normalized;
            }
            public DQ RotateTowards(DQ q, double step)
            {
                double angle = AngleTo(q);
                return angle == 0 ? this : Slerp(q, Math.Min(1, step / angle));
            }
        }

        sealed class Joint
        {
            public Transform bone;
            public DQ rest, last;
            public double length;
            public D3 tip, previous;
        }

        sealed class Ball
        {
            public Transform bone;
            public Vector3 local;
            public D3 centre;
            public double radius;
        }

        sealed class Solver
        {
            Joint[] joints;
            Ball[] spheres;
            double stiffness, damping;
            D3 pull, origin, axis, desired, anchor;
            DQ rotation;
            public Vector3 Offset { get; private set; }

            public static Solver Create(Transform root, Settings s)
            {
                if (s?.joints == null || s.lengths == null || s.joints.Length == 0 ||
                    s.lengths.Length != s.joints.Length) return null;
                var joints = new Joint[s.joints.Length];
                for (int i = 0; i < joints.Length; i++)
                {
                    var bone = Find(root, s.joints[i]);
                    if (!bone || s.lengths[i] <= 0 || (i > 0 && (bone == joints[i - 1].bone || !bone.IsChildOf(joints[i - 1].bone))))
                        return null;
                    var rest = DQ.Of(bone.localRotation);
                    joints[i] = new Joint { bone = bone, rest = rest, last = rest, length = s.lengths[i] };
                }
                var colliders = s.colliders ?? Array.Empty<Sphere>();
                var spheres = new Ball[colliders.Length];
                for (int i = 0; i < spheres.Length; i++)
                {
                    var c = colliders[i];
                    var bone = c == null ? null : Find(root, c.bone);
                    if (!bone || c.offset == null || c.offset.Length != 3) return null;
                    spheres[i] = new Ball {
                        bone = bone, local = new Vector3(c.offset[0], c.offset[1], c.offset[2]),
                        radius = c.radius + s.strandRadius
                    };
                }
                var g = s.gravityVector != null && s.gravityVector.Length == 3
                    ? new D3(s.gravityVector[0], s.gravityVector[1], s.gravityVector[2])
                    : new D3(0, -s.gravity, 0);
                return new Solver { joints = joints, spheres = spheres, stiffness = s.stiffness, damping = s.damping, pull = g };
            }

            public void Restore()
            {
                foreach (var j in joints) j.bone.localRotation = j.rest.ToQuaternion();
                Offset = Vector3.zero;
            }

            public void Init()
            {
                Advance(0, false);
                foreach (var j in joints) j.previous = j.tip;
            }

            void Target(Joint j)
            {
                origin = D3.Of(j.bone.position);
                rotation = DQ.Of(j.bone.rotation);
                axis = new D3(0, 1, 0).Rotate(rotation);
                desired = origin + axis * j.length;
            }

            static double Clearance(double distance, double length, double radius)
            {
                if (distance >= length + radius) return 0;
                if (distance <= radius) return Math.PI / 2;
                if (length * length >= distance * distance - radius * radius) return Math.Asin(radius / distance);
                return Math.Acos(Math.Min(1, (distance * distance + length * length - radius * radius) / (2 * distance * length)));
            }

            D3 Constrain(D3 direction, double length)
            {
                for (int pass = 0; pass < 3; pass++)
                {
                    bool changed = false;
                    foreach (var sphere in spheres)
                    {
                        var ray = sphere.centre - origin;
                        double distance = ray.Length;
                        if (distance < 1e-9) continue;
                        double angle = Clearance(distance, length, sphere.radius);
                        if (angle == 0) continue;
                        ray = ray.Normalized;
                        double dot = direction.Dot(ray);
                        if (dot <= Math.Cos(angle) + 1e-9) continue;
                        var side = direction + ray * -dot;
                        if (side.LengthSq < 1e-12)
                        {
                            side = Math.Abs(ray.z) > .99 ? new D3(1, 0, 0) : new D3(0, 0, 1);
                            side = side + ray * -side.Dot(ray);
                        }
                        direction = ray * Math.Cos(angle) + side.Normalized * Math.Sin(angle);
                        changed = true;
                    }
                    if (!changed) break;
                }
                return direction;
            }

            public void Advance(double dt, bool wrapped)
            {
                foreach (var j in joints) j.bone.localRotation = j.rest.ToQuaternion();
                origin = D3.Of(joints[0].bone.position);
                if (wrapped)
                {
                    var shift = origin - anchor;
                    foreach (var j in joints) { j.tip = j.tip + shift; j.previous = j.previous + shift; }
                }
                anchor = origin;
                foreach (var s in spheres) s.centre = D3.Of(s.bone.TransformPoint(s.local));
                var end = joints[joints.Length - 1];
                Target(end);
                var restTip = desired;
                foreach (var j in joints)
                {
                    Target(j);
                    var velocity = (j.tip - j.previous) * Math.Exp(-damping * dt);
                    var next = (j.tip + velocity).Lerp(desired, stiffness * dt * dt);
                    next = next + pull * dt * dt;
                    if (dt == 0) next = desired;
                    next = next - origin;
                    if (next.LengthSq < 1e-12) next = axis;
                    var bend = DQ.FromUnitVectors(axis, next.Normalized);
                    // Bound local flex, especially on animation cuts.
                    double angle = bend.AngleTo(DQ.Identity);
                    if (angle > 0.14) bend = bend.Slerp(DQ.Identity, 1 - 0.14 / angle);
                    if (spheres.Length > 0)
                        bend = DQ.FromUnitVectors(axis, Constrain(axis.Rotate(bend), j.length));
                    var local = j.rest * (rotation.Conjugate * bend * rotation);
                    j.bone.localRotation = local.ToQuaternion();
                    if (dt != 0 && j.last.AngleTo(local) > dt * 16)
                    {
                        // Limit the response to abrupt changes in the body spheres.
                        j.last = j.last.RotateTowards(local, dt * 16);
                        local = j.last;
                        j.bone.localRotation = local.ToQuaternion();
                        rotation = DQ.Of(j.bone.rotation);
                        axis = new D3(0, 1, 0).Rotate(rotation);
                        bend = DQ.Identity;
                    }
                    j.last = local;
                    j.previous = j.tip;
                    j.tip = origin + axis.Rotate(bend) * j.length;
                }
                Offset = (end.tip - restTip).ToVector3();
            }
        }
    }
}
