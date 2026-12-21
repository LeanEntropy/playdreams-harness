using System;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace PlayDreams.Characters.Tests
{
    // The port against the studio solver: SpringReference.json is client/spring.js on the fox tail
    // under a fixed root motion (tests/spring-reference.mjs). toleranceM is 10x the measured
    // doubles-vs-float32 drift of the JS solver itself.
    public sealed class SpringReferenceTests
    {
        const string ReferencePath = "Packages/com.playdreams.characters/Tests/EditMode/SpringReference.json";

        [Serializable] sealed class Node { public string name; public int parent; public float[] t, r, s; }
        [Serializable] sealed class Sample { public double t; public double[] offset; public double distance; }
        [Serializable] sealed class Motion { public string root; public double[] amplitude, frequency; public double yawDeg, yawFrequency; }

        [Serializable]
        sealed class Reference
        {
            public int hz;
            public Motion motion;
            public CharacterSpring.Settings settings;
            public Node[] nodes;
            public Sample[] samples;
            public double toleranceM;
        }

        static Reference Load()
        {
            var text = AssetDatabase.LoadAssetAtPath<TextAsset>(ReferencePath);
            Assert.IsNotNull(text, "missing " + ReferencePath);
            var data = JsonUtility.FromJson<Reference>(text.text);
            Assert.AreEqual(120, data.hz);
            Assert.AreEqual(4, data.samples.Length);
            Assert.Greater(data.toleranceM, 0);
            return data;
        }

        static Transform Build(Reference data)
        {
            var objects = new Transform[data.nodes.Length];
            for (int i = 0; i < objects.Length; i++)
            {
                var n = data.nodes[i];
                objects[i] = new GameObject(n.name).transform;
                if (n.parent >= 0) objects[i].SetParent(objects[n.parent], false);
                objects[i].localPosition = new Vector3(n.t[0], n.t[1], n.t[2]);
                objects[i].localRotation = new Quaternion(n.r[0], n.r[1], n.r[2], n.r[3]);
                objects[i].localScale = new Vector3(n.s[0], n.s[1], n.s[2]);
            }
            return objects[0];
        }

        static void Pose(Transform root, Motion m, double t)
        {
            double half = m.yawDeg * Math.PI / 360 * Math.Sin(2 * Math.PI * m.yawFrequency * t);
            root.localPosition = new Vector3(
                (float)(m.amplitude[0] * Math.Sin(2 * Math.PI * m.frequency[0] * t)),
                (float)(m.amplitude[1] * Math.Sin(2 * Math.PI * m.frequency[1] * t)),
                (float)(m.amplitude[2] * Math.Sin(2 * Math.PI * m.frequency[2] * t)));
            root.localRotation = new Quaternion(0, (float)Math.Sin(half), 0, (float)Math.Cos(half));
        }

        static Vector3[] Run(Reference data, CharacterSpring.Settings settings)
        {
            var root = Build(data);
            try
            {
                Assert.AreEqual(data.motion.root, root.name);
                var spring = root.gameObject.AddComponent<CharacterSpring>();
                spring.autoStep = false;
                spring.settings = settings;
                Pose(root, data.motion, 0);
                Assert.IsTrue(spring.Bind());
                var offsets = new Vector3[data.samples.Length];
                int last = (int)Math.Round(data.samples[data.samples.Length - 1].t * data.hz);
                for (int k = 1; k <= last; k++)
                {
                    Pose(root, data.motion, (double)k / data.hz);
                    spring.Step(1f / data.hz);
                    for (int i = 0; i < data.samples.Length; i++)
                        if ((int)Math.Round(data.samples[i].t * data.hz) == k) offsets[i] = spring.TipOffset(0);
                }
                return offsets;
            }
            finally { UnityEngine.Object.DestroyImmediate(root.gameObject); }
        }

        static double MaxDiff(Reference data, Vector3[] offsets)
        {
            double worst = 0;
            for (int i = 0; i < offsets.Length; i++)
            {
                var o = data.samples[i].offset;
                double dx = offsets[i].x - o[0], dy = offsets[i].y - o[1], dz = offsets[i].z - o[2];
                worst = Math.Max(worst, Math.Sqrt(dx * dx + dy * dy + dz * dz));
            }
            return worst;
        }

        [Test]
        public void FoxTailMatchesStudioSolverWithinMeasuredTolerance()
        {
            var data = Load();
            var offsets = Run(data, data.settings);
            double worst = MaxDiff(data, offsets);
            TestContext.WriteLine($"max |unity - spring.js| tip offset = {worst:E3} m (tolerance {data.toleranceM} m)");
            Debug.Log($"PD_SPRING_DIFF {worst:R} {data.toleranceM:R}");
            for (int i = 0; i < offsets.Length; i++)
                Assert.AreEqual(data.samples[i].distance, offsets[i].magnitude, data.toleranceM, "t=" + data.samples[i].t);
            Assert.LessOrEqual(worst, data.toleranceM);
        }

        [Test]
        public void StifferChainLeavesTheToleranceBand()
        {
            var data = Load();
            var s = data.settings;
            var stiffer = new CharacterSpring.Settings {
                joints = s.joints, lengths = s.lengths, stiffness = s.stiffness * 1.2f, damping = s.damping,
                gravity = s.gravity, strandRadius = s.strandRadius, colliders = s.colliders
            };
            Assert.Greater(MaxDiff(data, Run(data, stiffer)), data.toleranceM);
        }

        [Test]
        public void BindRefusesBrokenChainsAndRestoreReturnsRest()
        {
            var data = Load();
            var root = Build(data);
            try
            {
                var spring = root.gameObject.AddComponent<CharacterSpring>();
                spring.autoStep = false;
                var s = data.settings;
                spring.settings = new CharacterSpring.Settings {
                    joints = new[] { s.joints[1], s.joints[0] }, lengths = new[] { 1f, 1f }, stiffness = 900, damping = 32
                };
                Assert.IsFalse(spring.Bind(), "a chain must run root to tip");
                spring.settings = new CharacterSpring.Settings {
                    joints = new[] { "Tail1", "Missing" }, lengths = new[] { 1f, 1f }, stiffness = 900, damping = 32
                };
                Assert.IsFalse(spring.Bind());

                spring.settings = s;
                var tail = CharacterSpring.Find(root, "Tail4");
                var rest = tail.localRotation;
                Assert.IsTrue(spring.Bind());
                for (int k = 1; k <= 30; k++)
                {
                    Pose(root, data.motion, k / 120.0);
                    spring.Step(1f / 120);
                }
                Assert.Greater(Quaternion.Angle(rest, tail.localRotation), 0.01f);
                Assert.Greater(spring.TipOffset(0).magnitude, 0.01f);
                spring.Restore();
                Assert.AreEqual(0f, Quaternion.Angle(rest, tail.localRotation), 1e-3f);
                Assert.AreEqual(Vector3.zero, spring.TipOffset(0));
                Assert.AreEqual(Vector3.zero, spring.TipOffset(5));
            }
            finally { UnityEngine.Object.DestroyImmediate(root.gameObject); }
        }

        [Test]
        public void SubstepsRunAtAFixed120Hz()
        {
            var data = Load();
            var root = Build(data);
            try
            {
                var spring = root.gameObject.AddComponent<CharacterSpring>();
                spring.autoStep = false;
                spring.settings = data.settings;
                Pose(root, data.motion, 0);
                Assert.IsTrue(spring.Bind());
                var settled = spring.TipOffset(0);
                Pose(root, data.motion, 0.1);
                spring.Step(0.004f);
                Assert.IsTrue(settled.Equals(spring.TipOffset(0)), "under one substep nothing advances");
                spring.Step(0.0044f);
                Assert.Greater(spring.TipOffset(0).magnitude, 1e-3f, "the second call crosses 1/120 s");
            }
            finally { UnityEngine.Object.DestroyImmediate(root.gameObject); }
        }

        [Test]
        public void ManifestSpringConvertsAxesAndMeasuresLengths()
        {
            var root = new GameObject("Root").transform;
            try
            {
                var a = new GameObject("A").transform;
                a.SetParent(root, false);
                var b = new GameObject("B").transform;
                b.SetParent(a, false);
                b.localPosition = new Vector3(0, 0.25f, 0);
                var end = new GameObject("B_end").transform;
                end.SetParent(b, false);
                end.localPosition = new Vector3(0, 0.1f, 0);
                var spring = new CharacterCatalog.Spring {
                    chain = new[] { "A", "B" }, stiffness = 900, damping = 32, radius = 0.02f,
                    gravity = new Vector3(1, -2, 3),
                    colliders = new[] { new CharacterCatalog.SpringCollider { bone = "A", radius = 0.1f, offset = new Vector3(0.5f, 0, 0.25f) } }
                };
                var x = CharacterSpring.FromManifest(root, spring, CharacterHeadOffset.Basis.MirrorX);
                Assert.AreEqual(2, x.lengths.Length);
                Assert.AreEqual(0.25f, x.lengths[0], 1e-6f);
                Assert.AreEqual(0.1f, x.lengths[1], 1e-6f, "the last joint reaches its first child");
                CollectionAssert.AreEqual(new[] { -1f, -2f, 3f }, x.gravityVector);
                CollectionAssert.AreEqual(new[] { -0.5f, 0f, 0.25f }, x.colliders[0].offset);
                Assert.AreEqual(0.02f, x.strandRadius);
                var z = CharacterSpring.FromManifest(root, spring, CharacterHeadOffset.Basis.MirrorZ);
                CollectionAssert.AreEqual(new[] { 1f, -2f, -3f }, z.gravityVector);
                spring.chain = new[] { "B", "A" };
                Assert.IsNull(CharacterSpring.FromManifest(root, spring, CharacterHeadOffset.Basis.MirrorX));
            }
            finally { UnityEngine.Object.DestroyImmediate(root.gameObject); }
        }
    }
}
