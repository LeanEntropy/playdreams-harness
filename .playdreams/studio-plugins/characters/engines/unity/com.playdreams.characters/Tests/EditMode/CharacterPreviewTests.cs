using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using NUnit.Framework;
using PlayDreams.Characters.Editor;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace PlayDreams.Characters.Tests
{
    public sealed class CharacterPreviewTests
    {
        const string Folder = "Assets/PlayDreamsPreviewTests", Prefab = Folder + "/hero.prefab";
        const string Shade = @"Shader ""Hidden/PlayDreamsPreviewTest"" {
 Properties { _Tint(""Tint"",Float)=0 }
 SubShader { Pass { Cull Off CGPROGRAM
  #pragma vertex vert
  #pragma fragment frag
  #include ""UnityCG.cginc""
  float _Tint;
  float4 vert(float4 p:POSITION):SV_POSITION { return UnityObjectToClipPos(p); }
  half4 frag():SV_Target { return half4(1,_Tint,0,1); }
 ENDCG } } }";
        string scratch, first, second;
        int requests;

        [OneTimeSetUp]
        public void Build()
        {
            if (SystemInfo.graphicsDeviceType == GraphicsDeviceType.Null) Assert.Ignore("A picture needs a graphics card.");
            scratch = Path.Combine(Path.GetFullPath("Temp"), "PlayDreamsPreview" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            Directory.CreateDirectory(Folder + "/hero");
            File.WriteAllText(Folder + "/probe.shader", Shade);
            first = Model(1);
            second = Model(2);
            AssetDatabase.Refresh();
            var material = new Material(AssetDatabase.LoadAssetAtPath<Shader>(Folder + "/probe.shader"));
            AssetDatabase.CreateAsset(material, Folder + "/coat.mat");
            Save(first, Prefab, root => root.AddComponent<PreviewProbe>());
            Save(first, Folder + "/bare.prefab", root => { });
            AssetDatabase.SaveAssets();
        }

        [OneTimeTearDown]
        public void Clean()
        {
            AssetDatabase.DeleteAsset(Folder);
            if (scratch != null) Directory.Delete(scratch, true);
        }

        [SetUp]
        public void Reset()
        {
            PreviewProbe.Mode = "";
            PreviewProbe.Calls = 0;
            EditorSceneManager.NewScene(NewSceneSetup.EmptyScene);
        }

        static void Save(string digest, string path, Action<GameObject> with)
        {
            var root = new GameObject("Hero");
            var source = AssetDatabase.LoadAssetAtPath<GameObject>(Folder + "/hero/hero." + digest + ".glb");
            Assert.IsNotNull(source, "the test model did not import");
            var model = (GameObject)PrefabUtility.InstantiatePrefab(source, root.transform);
            foreach (var renderer in model.GetComponentsInChildren<Renderer>())
                renderer.sharedMaterial = AssetDatabase.LoadAssetAtPath<Material>(Folder + "/coat.mat");
            with(root);
            PrefabUtility.SaveAsPrefabAsset(root, path);
            UnityEngine.Object.DestroyImmediate(root);
        }

        // One triangle on a node, and a clip Walk that moves it sideways. `size` makes another model.
        static string Model(float size)
        {
            var bin = new MemoryStream();
            using (var w = new BinaryWriter(bin, Encoding.UTF8, true))
                foreach (float f in new[] { -size, 0, 0, size, 0, 0, 0, size, 0, /* time */ 0, 1, /* move */ 0, 0, 0, size, 0, 0 })
                    w.Write(f);
            string json = "{\"asset\":{\"version\":\"2.0\"},\"scene\":0,\"scenes\":[{\"nodes\":[0]}]," +
                "\"nodes\":[{\"name\":\"Rig\",\"children\":[1]},{\"name\":\"Body\",\"mesh\":0}]," +
                "\"meshes\":[{\"primitives\":[{\"attributes\":{\"POSITION\":0}}]}]," +
                "\"animations\":[{\"name\":\"Walk\",\"samplers\":[{\"input\":1,\"output\":2}],\"channels\":[{\"sampler\":0," +
                "\"target\":{\"node\":1,\"path\":\"translation\"}}]}]," +
                "\"accessors\":[{\"bufferView\":0,\"componentType\":5126,\"count\":3,\"type\":\"VEC3\"," +
                "\"min\":[-" + size + ",0,0],\"max\":[" + size + "," + size + ",0]}," +
                "{\"bufferView\":1,\"componentType\":5126,\"count\":2,\"type\":\"SCALAR\",\"min\":[0],\"max\":[1]}," +
                "{\"bufferView\":2,\"componentType\":5126,\"count\":2,\"type\":\"VEC3\"}]," +
                "\"bufferViews\":[{\"buffer\":0,\"byteLength\":36},{\"buffer\":0,\"byteOffset\":36,\"byteLength\":8}," +
                "{\"buffer\":0,\"byteOffset\":44,\"byteLength\":24}],\"buffers\":[{\"byteLength\":68}]}";
            json = json.PadRight((json.Length + 3) / 4 * 4);
            var glb = new MemoryStream();
            using (var w = new BinaryWriter(glb))
            {
                w.Write(0x46546C67); w.Write(2); w.Write(28 + json.Length + 68);
                w.Write(json.Length); w.Write(0x4E4F534A); w.Write(Encoding.ASCII.GetBytes(json));
                w.Write(68); w.Write(0x004E4942); w.Write(bin.ToArray());
            }
            byte[] bytes = glb.ToArray();
            string digest;
            using (var hash = SHA256.Create())
                digest = BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
            File.WriteAllBytes(Folder + "/hero/hero." + digest + ".glb", bytes);
            return digest;
        }

        string Path_(string name) => Path.Combine(scratch, name);

        CharacterPreview.Result Render(float tint, Action<CharacterPreview.Request> with = null, string id = null)
        {
            id = id ?? "r" + ++requests;
            var request = new CharacterPreview.Request {
                version = CharacterPreview.Version, id = id, project = Path.GetFullPath("."), prefab = Prefab, extension = PreviewProbe.Id, values = "{\"tint\":" + tint + "}",
                clip = "", png = Path_(id + ".png"), width = 64, height = 48,
                eye = new float[] { 0, .5f, 8 }, target = new[] { 0, .5f, 0 }
            };
            with?.Invoke(request);
            File.WriteAllText(Path_(id + ".in"), JsonUtility.ToJson(request));
            CharacterPreview.RenderFile(Path_(id + ".in"), Path_(id + ".out"));
            Assert.AreEqual(1 + SceneManager.sceneCount, 1 + EditorSceneManager.loadedRootSceneCount, "a preview scene was left open");
            var result = JsonUtility.FromJson<CharacterPreview.Result>(File.ReadAllText(Path_(id + ".out")));
            Assert.AreEqual(id, result.id);
            Assert.AreEqual(result.ok, File.Exists(request.png), "a picture exists only for a good answer");
            return result;
        }

        byte[] Picture(float tint, Action<CharacterPreview.Request> with = null)
        {
            var result = Render(tint, with);
            Assert.IsTrue(result.ok, result.code + " " + result.error + " " + string.Join(", ", result.changed));
            return File.ReadAllBytes(Path_(result.id + ".png"));
        }

        [Test]
        public void OnlyTheProjectThatWasAskedForDraws()
        {
            string here = Path.GetFullPath("."), other = Path_("other");
            Directory.CreateDirectory(Path.Combine(other, "Temp"));
            foreach (string project in new[] { null, "", ".", other, Path_("none") })
            {
                var refused = Render(.1f, r => r.project = project);
                Assert.AreEqual("WRONG_PROJECT", refused.code, project);
                StringAssert.Contains(here, refused.error);
            }
            Assert.AreEqual(0, PreviewProbe.Calls, "nothing of the wrong project ran");
            Assert.AreEqual("WRONG_PROJECT", Render(.1f, r => { r.project = other; r.prefab = "none"; }).code, "asked before loading");
            Assert.IsTrue(Render(.1f, r => r.project = here + Path.DirectorySeparatorChar).ok);
            if (Application.platform != RuntimePlatform.WindowsEditor) return;
            Assert.IsTrue(Render(.1f, r => r.project = here.Replace('\\', '/').ToUpperInvariant()).ok);
            Assert.IsTrue(Render(.1f, r => r.project = here.ToLowerInvariant()).ok);
            string link = Path_("link");
            using (var made = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe",
                "/d /c mklink /J \"" + link + "\" \"" + here + "\"") { UseShellExecute = false, CreateNoWindow = true }))
                made.WaitForExit();
            try { Assert.IsTrue(Render(.1f, r => r.project = link).ok, "through a link"); }
            finally { Directory.Delete(link); }
        }

        [Test]
        public void ThePictureFollowsTheValueAndRepeatsExactly()
        {
            byte[] dry = Picture(0), wet = Picture(1), again = Picture(0);
            CollectionAssert.AreEqual(dry, again);
            CollectionAssert.AreNotEqual(dry, wet);
        }

        [Test]
        public void TheClipAndTheCameraReachThePicture()
        {
            byte[] still = Picture(0);
            CollectionAssert.AreNotEqual(still, Picture(0, r => { r.clip = "Walk"; r.seconds = .5f; }));
            CollectionAssert.AreNotEqual(still, Picture(0, r => r.eye = new float[] { 6, .5f, 6 }));
            // Studio +X is the picture's right side when the camera stands at +Z, as in the studio.
            float Middle(byte[] png)
            {
                var image = new Texture2D(2, 2);
                image.LoadImage(png);
                var lit = Enumerable.Range(0, 64 * 48).Where(i => image.GetPixels32()[i].b < 20).Select(i => i % 64).ToArray();
                UnityEngine.Object.DestroyImmediate(image);
                return (float)lit.Average();
            }
            Assert.Greater(Middle(Picture(0, r => { r.clip = "Walk"; r.seconds = 1; })), Middle(still) + 3);
        }

        [Test]
        public void AComponentThatFollowsTheRulesChangesNothing()
        {
            string[] files = Directory.GetFiles(Folder, "*", SearchOption.AllDirectories);
            var before = files.Select(File.ReadAllBytes).ToArray();
            var active = SceneManager.GetActiveScene();
            var material = AssetDatabase.LoadAssetAtPath<Material>(Folder + "/coat.mat");
            Picture(1);
            AssetDatabase.SaveAssets();
            Assert.AreEqual(0, material.GetFloat("_Tint"));
            Assert.IsFalse(active.isDirty);
            Assert.AreEqual(0, active.rootCount);
            for (int i = 0; i < files.Length; i++) CollectionAssert.AreEqual(before[i], File.ReadAllBytes(files[i]), files[i]);
        }

        [Test]
        public void AChangedSharedMaterialIsNamedAndGivesNoPicture()
        {
            var material = AssetDatabase.LoadAssetAtPath<Material>(Folder + "/coat.mat");
            PreviewProbe.Mode = "shared";
            var result = Render(1);
            material.SetFloat("_Tint", 0);
            Assert.AreEqual("CHANGED", result.code);
            StringAssert.Contains("coat.mat", string.Join(",", result.changed));
        }

        [Test]
        public void AnObjectLeftInTheOpenSceneIsNamed()
        {
            PreviewProbe.Mode = "scene";
            var result = Render(1);
            Assert.AreEqual("CHANGED", result.code);
            StringAssert.Contains("open scene", result.changed.Single());
        }

        [Test]
        public void TheSameRequestTwiceRendersOnce()
        {
            Assert.IsTrue(Render(1, null, "twice").ok);
            Assert.AreEqual(1, PreviewProbe.Calls);
            var written = File.GetLastWriteTimeUtc(Path_("twice.out"));
            CharacterPreview.RenderFile(Path_("twice.in"), Path_("twice.out"));
            Assert.AreEqual(1, PreviewProbe.Calls);
            Assert.AreEqual(written, File.GetLastWriteTimeUtc(Path_("twice.out")));
        }

        [Test]
        public void ARequestTheStudioGaveUpIsNotDrawn()
        {
            File.WriteAllText(Path_("late.in"), "{}");
            File.WriteAllText(Path_("late.in.claim"), "");
            CharacterPreview.RenderFile(Path_("late.in"), Path_("late.out"));
            Assert.IsFalse(File.Exists(Path_("late.out")));
        }

        [Test]
        public void ThePrefabsOwnModelIsNamedAndKept()
        {
            byte[] prefab = File.ReadAllBytes(Prefab);
            Assert.AreEqual(first, Render(0).model, "an earlier model stays the one that is named");
            CollectionAssert.AreEqual(prefab, File.ReadAllBytes(Prefab));
            Save(second, Folder + "/newer.prefab", root => root.AddComponent<PreviewProbe>());
            Assert.AreEqual(second, Render(0, r => r.prefab = Folder + "/newer.prefab").model);
        }

        [Test]
        public void EveryFailureIsNamed()
        {
            string Code(Action<CharacterPreview.Request> with) => Render(0, with).code;
            Assert.AreEqual("NO_PREFAB", Code(r => r.prefab = Folder + "/none.prefab"));
            Assert.AreEqual("NO_PREFAB", Code(r => r.prefab = "Assets/../Assets/x.prefab"));
            Assert.AreEqual("NO_CLIP", Code(r => r.clip = "Fly"));
            Assert.AreEqual("NO_COMPONENT", Code(r => r.prefab = Folder + "/bare.prefab"));
            Assert.AreEqual("REQUEST", Code(r => r.width = 100000));
            Assert.AreEqual("BLANK", Code(r => r.target = new float[] { 0, .5f, 90 }));
            PreviewProbe.Mode = "throw";
            var thrown = Render(0);
            Assert.AreEqual("APPLY", thrown.code);
            StringAssert.Contains("no cloak", thrown.error);
        }
    }
}
