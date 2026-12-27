// characters-unity-proof-cs-edit — the EditMode proof tests (C#) of characters-unity-proof.mjs:
// import, digest, body clips, face clip, socket and springs, each one named test that judges in
// Unity and prints one PD_DETAIL line. characters-unity-proof-cs.mjs writes it into the project.
export const EDIT_CS = String.raw`using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using PlayDreams.Characters.Editor;
using Object = UnityEngine.Object;

namespace PlayDreams.Characters.Proof
{
    public sealed class CharacterProofEditTests
    {
        [Serializable] sealed class Sample { public double t; public double[] offset; public double distance; }
        [Serializable] sealed class Motion { public string root; public double[] amplitude, frequency; public double yawDeg, yawFrequency; }
        [Serializable] sealed class Reference { public int hz; public Motion motion; public CharacterSpring.Settings settings; public Sample[] samples; public double toleranceM; }

        [Serializable] struct Look { public float glow; public bool on; public string tone; }
        sealed class ProofLook : ICharacterExtension
        {
            readonly string id;
            public Look seen;
            public ProofLook(string id) { this.id = id; }
            public string ExtensionId => id;
            public void Apply(string valuesJson, float seconds) { seen = JsonUtility.FromJson<Look>(valuesJson); }
        }

        static string GlbPath(CharacterCatalog.Entry e) => AssetDatabase.GetAssetPath(e.prefab);

        static AnimationClip Clip(string glb, string name) =>
            AssetDatabase.LoadAllAssetsAtPath(glb).OfType<AnimationClip>().FirstOrDefault(c => c.name == name);

        [Test]
        public void Import()
        {
            var s = ProofSpec.Load();
            var catalog = AssetDatabase.LoadAssetAtPath<CharacterCatalog>(s.catalog);
            Assert.IsNotNull(catalog, "ImportBatch wrote no catalog at " + s.catalog);
            CollectionAssert.AreEquivalent(s.ids, catalog.characters.Select(c => c.id).ToArray());
            for (int i = 0; i < s.ids.Length; i++)
            {
                var e = s.Entry(s.ids[i]);
                Assert.AreEqual(s.shas[i], e.sha256, s.ids[i] + " sha256");
                Assert.AreEqual(s.revs[i], e.revision, s.ids[i] + " revision");
                Assert.IsNotNull(e.prefab, s.ids[i] + " has no imported prefab");
                string want = s.exportRoot + s.ids[i] + "/" + s.ids[i] + "." + s.shas[i] + ".glb";
                Assert.AreEqual(want, GlbPath(e));
                Assert.AreEqual(s.shas[i], ProofSpec.Sha(want));
            }
            var look = new ProofLook(s.look);
            var main = s.Entry(s.main);
            look.Apply(main.ValuesJson(look.ExtensionId), 0f);
            Assert.AreEqual(s.lookGlow, look.seen.glow, 1e-6f, main.ValuesJson(s.look));
            Assert.AreEqual(s.lookOn, look.seen.on);
            Assert.AreEqual(s.lookTone, look.seen.tone);
            Assert.IsNull(main.ValuesJson("local-none"));
            Assert.IsNull(s.Entry(s.winks).ValuesJson(s.look), "values on a character that has none");
            ProofSpec.Detail(catalog.characters.Length + " character(s) in the catalog; digest, revision and glTFast prefab match the manifest; ICharacterExtension reads the published values");
        }

        [Test]
        public void Digest()
        {
            var s = ProofSpec.Load();
            Assert.AreNotEqual(ProofSpec.Sha(s.exportRoot + s.tamperGlb), ProofSpec.Sha(Path.GetDirectoryName(s.tamper) + "/" + s.tamperGlb));
            var import = typeof(CharacterImporter).GetMethod("Import", BindingFlags.NonPublic | BindingFlags.Static);
            Assert.IsNotNull(import, "CharacterImporter.Import");
            var thrown = Assert.Throws<TargetInvocationException>(() => import.Invoke(null, new object[] { s.tamper, false }));
            Assert.IsInstanceOf<InvalidDataException>(thrown.InnerException);
            StringAssert.StartsWith("Digest mismatch", thrown.InnerException.Message);
            Assert.IsFalse(File.Exists(Path.GetDirectoryName(s.tamper) + "/PlayDreamsCharacters.asset"), "no catalog for a refused manifest");
            ProofSpec.Detail("a one-byte-flipped GLB is refused: \"" + thrown.InnerException.Message.Split(new[] { " for " }, StringSplitOptions.None)[0] + "\", no catalog written");
        }

        [Test]
        public void BodyClips()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.main);
            CollectionAssert.AreEqual(s.clips, e.clips, "catalog clips");
            var imported = AssetDatabase.LoadAllAssetsAtPath(GlbPath(e)).OfType<AnimationClip>().Select(c => c.name).ToArray();
            var missing = s.clips.Where(n => !imported.Contains(n)).ToArray();
            Assert.IsEmpty(missing, "not imported: " + string.Join(", ", missing) + "; glTFast clips: " + string.Join(", ", imported));
            var instance = Object.Instantiate(e.prefab);
            try
            {
                var bones = instance.GetComponentsInChildren<Transform>(true);
                foreach (var name in s.clips)
                {
                    var clip = Clip(GlbPath(e), name);
                    Assert.Greater(clip.length, 0f, name);
                    clip.SampleAnimation(instance, 0f);
                    var start = bones.Select(b => b.localRotation).ToArray();
                    float moved = 0;
                    foreach (var t in new[] { 0.25f, 0.5f, 0.75f })
                    {
                        clip.SampleAnimation(instance, clip.length * t);
                        for (int i = 0; i < bones.Length; i++)
                            moved = Mathf.Max(moved, Quaternion.Angle(start[i], bones[i].localRotation));
                    }
                    Assert.Greater(moved, 0.1f, name + " moves no bone");
                }
            }
            finally { Object.DestroyImmediate(instance); }
            ProofSpec.Detail(s.clips.Length + " clip(s) imported by name, each samples onto the rig and moves it");
        }

        [Test]
        public void FaceClip()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.greeting);
            Assert.AreEqual(1, e.faceClips?.Length ?? 0, "faceClips");
            var face = e.faceClips[0];
            Assert.AreEqual(s.take, face.name);
            Assert.AreEqual(s.faceClipPath, face.path);
            Assert.AreEqual(face.sha256, ProofSpec.Sha(s.exportRoot + face.path), "face clip digest");
            var clip = Clip(GlbPath(e), s.take);
            Assert.IsNotNull(clip, "no " + s.take + " clip in the GLB");
            var instance = Object.Instantiate(e.prefab);
            try
            {
                var mesh = instance.GetComponentsInChildren<SkinnedMeshRenderer>(true)
                    .FirstOrDefault(r => r.sharedMesh && r.sharedMesh.GetBlendShapeIndex(s.shape) >= 0);
                Assert.IsNotNull(mesh, "no blend shape " + s.shape);
                int index = mesh.sharedMesh.GetBlendShapeIndex(s.shape);
                // glTFast adds each morph target as one frame of weight 1 (not 100): weight / frame
                // weight is the fraction of the target applied, the glTF weight.
                float full = mesh.sharedMesh.GetBlendShapeFrameWeight(index, mesh.sharedMesh.GetBlendShapeFrameCount(index) - 1);
                var got = new List<string>();
                for (int i = 0; i < s.morphTimes.Length; i++)
                {
                    clip.SampleAnimation(instance, s.morphTimes[i]);
                    float weight = mesh.GetBlendShapeWeight(index) / full;
                    got.Add(weight.ToString("F3"));
                    Assert.AreEqual(s.morphWeights[i], weight, 0.01f, s.shape + " at " + s.morphTimes[i] + " s");
                }
                ProofSpec.Detail(s.shape + " " + string.Join("/", got) + " within 0.01 of the keys at " + string.Join("/", s.morphTimes) + " s; face clip digest matches");
            }
            finally { Object.DestroyImmediate(instance); }
        }

        [Test]
        public void Socket()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.main);
            var instance = Object.Instantiate(e.prefab);
            try
            {
                var loadout = instance.AddComponent<CharacterLoadout>();
                Assert.IsTrue(loadout.Setup(instance.transform, e));
                var bone = CharacterSpring.Find(instance.transform, s.socketBone);
                var offset = loadout.SocketOffset(s.socket);
                Assert.IsNotNull(offset, "no socket " + s.socket);
                Assert.AreSame(bone, offset.parent.parent);
                Assert.AreEqual("Socket_" + s.socket, offset.parent.name);
                var p = s.socketPos;
                var q = s.socketQuat;
                var pos = new Vector3(-p[0], p[1], p[2]);
                var rot = new Quaternion(q[0], -q[1], -q[2], q[3]).normalized;
                float posError = (offset.localPosition - pos).magnitude;
                float degError = Quaternion.Angle(offset.localRotation, rot);
                float worldError = (offset.position - bone.TransformPoint(pos)).magnitude;
                Assert.LessOrEqual(posError, 1e-6f);
                Assert.LessOrEqual(degError, 1e-2f);
                Assert.LessOrEqual(worldError, 1e-4f);
                ProofSpec.Detail("Socket_" + s.socket + " under " + s.socketBone + ": glTF pos/quat mirrored on X (pos " + posError.ToString("E1") + " m, " + degError.ToString("E1") + " deg, world " + worldError.ToString("E1") + " m)");
            }
            finally { Object.DestroyImmediate(instance); }
        }

        static void Pose(Transform root, Motion m, double t)
        {
            // The reference motion in glTF axes, mirrored on X as glTFast imports it.
            double half = m.yawDeg * Math.PI / 360 * Math.Sin(2 * Math.PI * m.yawFrequency * t);
            root.localPosition = new Vector3(
                (float)(-m.amplitude[0] * Math.Sin(2 * Math.PI * m.frequency[0] * t)),
                (float)(m.amplitude[1] * Math.Sin(2 * Math.PI * m.frequency[1] * t)),
                (float)(m.amplitude[2] * Math.Sin(2 * Math.PI * m.frequency[2] * t)));
            root.localRotation = new Quaternion(0, -(float)Math.Sin(half), 0, (float)Math.Cos(half));
        }

        // The published fox tail under spring-reference.json's root motion against spring.js, within its
        // toleranceM (0.0106 m). Measured on the first 6000.7.0f1 run: max tip difference 2.036e-3 m,
        // chain lengths of the glTFast rig equal to the reference's within 1e-4 m.
        [Test]
        public void Springs()
        {
            var s = ProofSpec.Load();
            var text = AssetDatabase.LoadAssetAtPath<TextAsset>(s.reference);
            Assert.IsNotNull(text, "missing " + s.reference);
            var data = JsonUtility.FromJson<Reference>(text.text);
            var e = s.Entry(s.main);
            Assert.AreEqual(1, e.springs?.Length ?? 0, "springs");
            var instance = Object.Instantiate(e.prefab);
            try
            {
                var root = CharacterSpring.Find(instance.transform, data.motion.root);
                Assert.IsNotNull(root, "no node " + data.motion.root);
                Pose(root, data.motion, 0);
                var settings = CharacterSpring.FromManifest(instance.transform, e.springs[0], CharacterHeadOffset.Basis.MirrorX);
                Assert.IsNotNull(settings, "FromManifest refused the published chain");
                double lengthError = 0;
                for (int i = 0; i < settings.lengths.Length; i++)
                    lengthError = Math.Max(lengthError, Math.Abs(settings.lengths[i] - data.settings.lengths[i]));
                Assert.LessOrEqual(lengthError, 1e-4, "chain lengths of the imported rig");
                var spring = instance.AddComponent<CharacterSpring>();
                spring.autoStep = false;
                spring.settings = settings;
                Assert.IsTrue(spring.Bind());
                double worst = 0;
                int last = (int)Math.Round(data.samples[data.samples.Length - 1].t * data.hz);
                for (int k = 1; k <= last; k++)
                {
                    Pose(root, data.motion, (double)k / data.hz);
                    spring.Step(1f / data.hz);
                    foreach (var sample in data.samples)
                    {
                        if ((int)Math.Round(sample.t * data.hz) != k) continue;
                        var o = spring.TipOffset(0);
                        double dx = o.x + sample.offset[0], dy = o.y - sample.offset[1], dz = o.z - sample.offset[2];
                        worst = Math.Max(worst, Math.Sqrt(dx * dx + dy * dy + dz * dz));
                        Assert.AreEqual(sample.distance, o.magnitude, data.toleranceM, "tip distance at " + sample.t + " s");
                    }
                }
                Assert.LessOrEqual(worst, data.toleranceM, "max tip offset difference");
                ProofSpec.Detail("published fox tail vs spring.js: max tip difference " + worst.ToString("E3") + " m within toleranceM " + data.toleranceM + " m at " + string.Join("/", data.samples.Select(x => x.t)) + " s");
            }
            finally { Object.DestroyImmediate(instance); }
        }
    }
}
`;
