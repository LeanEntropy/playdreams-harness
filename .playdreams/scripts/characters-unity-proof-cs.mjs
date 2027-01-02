// characters-unity-proof-cs — the C# half of characters-unity-proof.mjs: two proof test assemblies the
// runner writes into the throwaway Unity project (Assets/PlayDreamsProof). Each check of the proof is
// one named test here; the runner maps the results XML back to the checks. The tests read their
// inputs from ProofSpec/spec.json (project root, outside Assets) and judge in Unity; every passing
// test prints one `PD_DETAIL <text>` line the report carries.
import { EDIT_CS } from "./characters-unity-proof-cs-edit.mjs";

export const NS = "PlayDreams.Characters.Proof";
export const SPEC_FILE = "ProofSpec/spec.json";
export const EDIT_CLASS = `${NS}.CharacterProofEditTests`;
export const PLAY_CLASS = `${NS}.CharacterProofPlayTests`;

const PLAY_ASM = "PlayDreams.Characters.Proof.PlayMode";
const EDIT_ASM = "PlayDreams.Characters.Proof.EditMode";

const asmdef = (o) => `${JSON.stringify(o, null, 2)}\n`;

// The shared spec reader lives in the PlayMode assembly (all platforms); the Editor-only EditMode
// assembly references it.
const SPEC_CS = String.raw`using System;
using System.IO;
using System.Security.Cryptography;
using NUnit.Framework;
using UnityEngine;

namespace PlayDreams.Characters.Proof
{
    [Serializable]
    public sealed class ProofSpec
    {
        public string catalog, exportRoot, tamper, tamperGlb, main, greeting, winks, take, shape, bone,
            headJoint, eyeNode, socket, socketBone, carry, free, item, reference, faceClipPath, look, lookTone;
        public string[] ids, shas, revs, clips;
        public int node;
        public float[] morphTimes, morphWeights, headTimes, headDeg, eyeTimes, socketPos, socketQuat;
        public int[] eyeBits;
        public float lookGlow;
        public bool lookOn;

        public static ProofSpec Load()
        {
            Assert.IsTrue(File.Exists("__SPEC_FILE__"), "missing __SPEC_FILE__");
            return JsonUtility.FromJson<ProofSpec>(File.ReadAllText("__SPEC_FILE__"));
        }

        public CharacterCatalog.Entry Entry(string id)
        {
#if UNITY_EDITOR
            var catalog = UnityEditor.AssetDatabase.LoadAssetAtPath<CharacterCatalog>(this.catalog);
            Assert.IsNotNull(catalog, "no catalog at " + this.catalog);
            var entry = Array.Find(catalog.characters, e => e.id == id);
            Assert.IsNotNull(entry, "no catalog entry " + id);
            return entry;
#else
            throw new InvalidOperationException("the proof runs in the Editor");
#endif
        }

        public static string Sha(string path)
        {
            using (var stream = File.OpenRead(path))
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        public static void Detail(string text) => TestContext.Out.WriteLine("PD_DETAIL " + text);
    }
}
`.replaceAll("__SPEC_FILE__", () => SPEC_FILE);

const PLAY_CS = String.raw`using System.Collections;
using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace PlayDreams.Characters.Proof
{
    public sealed class CharacterProofPlayTests
    {
        [UnityTest]
        public IEnumerator HeadOffset()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.greeting);
            Assert.IsNotNull(e.headOffset, "the importer set no head offset on " + s.greeting);
            Assert.AreEqual(s.take, e.headOffset.take);
            Assert.AreEqual(s.node, e.headOffset.node);
            Assert.IsNotNull(e.headOffsetRef, "no v2 headOffset reference");
            Assert.AreEqual(s.take, e.headOffsetRef.take);
            Assert.AreEqual(s.headJoint, e.headOffsetRef.joint);
            var instance = Object.Instantiate(e.prefab);
            yield return null;
            var target = CharacterSpring.Find(instance.transform, s.bone);
            Assert.IsNotNull(target, "no joint " + s.bone);
            var rest = target.localRotation;
            var head = instance.AddComponent<CharacterHeadOffset>();
            Assert.IsTrue(head.Bind(e.headOffset, s.take, s.node, target, CharacterHeadOffset.Basis.MirrorX));
            var seen = new List<string>();
            for (int i = 0; i < s.headTimes.Length; i++)
            {
                head.Seek(s.headTimes[i]);
                float deg = Quaternion.Angle(rest, target.localRotation);
                seen.Add(deg.ToString("F2"));
                Assert.AreEqual(s.headDeg[i], deg, 0.5f, "nod at " + s.headTimes[i] + " s");
            }
            head.Restore();
            Assert.AreEqual(0f, Quaternion.Angle(rest, target.localRotation), 1e-3f);
            ProofSpec.Detail("local nod " + string.Join("/", seen) + " deg at " + string.Join("/", s.headTimes) + " s, rest restored");
            Object.Destroy(instance);
        }

        [UnityTest]
        public IEnumerator EyeAtlas()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.winks);
            Assert.IsNotNull(e.eyeAtlas, "the importer set no eye atlas on " + s.winks);
            Assert.AreEqual(s.eyeNode, e.eyeAtlas.nodeName);
            var instance = Object.Instantiate(e.prefab);
            yield return null;
            var node = CharacterSpring.Find(instance.transform, s.eyeNode);
            Assert.IsNotNull(node, "no node " + s.eyeNode);
            var renderer = node.GetComponent<Renderer>();
            Assert.IsNotNull(renderer, "no renderer on " + s.eyeNode);
            var material = renderer.sharedMaterial;
            string slot = null;
            foreach (var p in new[] { "baseColorTexture", "_BaseMap", "_MainTex", "_BaseColorMap" })
                if (material.HasProperty(p) && material.GetTexture(p)) { slot = p; break; }
            Assert.IsNotNull(slot, "no albedo texture on shader " + material.shader.name);
            var open = material.GetTexture(slot) as Texture2D;
            var eyes = node.gameObject.AddComponent<CharacterEyeAtlas>();
            Assert.IsTrue(eyes.Bind(e.eyeAtlas, slot),
                "Bind refused (texture readable " + (open && open.isReadable) + ", materials " + renderer.sharedMaterials.Length + ")");
            var bits = new List<string>();
            for (int i = 0; i < s.eyeTimes.Length; i++)
            {
                int got = eyes.Seek(s.eyeTimes[i]);
                bits.Add(got.ToString());
                Assert.AreEqual(s.eyeBits[i], got, "lids at " + s.eyeTimes[i] + " s");
                var shown = renderer.sharedMaterial.GetTexture(slot);
                Assert.AreEqual(got == 0, shown == open, "the albedo follows the lids at " + s.eyeTimes[i] + " s");
            }
            ProofSpec.Detail("lid bits " + string.Join("/", bits) + " at " + string.Join("/", s.eyeTimes) + " s; the albedo swaps with the lids");
            Object.Destroy(instance);
        }

        [UnityTest]
        public IEnumerator Loadout()
        {
            var s = ProofSpec.Load();
            var e = s.Entry(s.main);
            var carry = System.Array.Find(e.loadouts, l => l.name == s.carry);
            Assert.IsNotNull(carry, "no loadout " + s.carry);
            Assert.IsNotNull(carry.items[0].prefab, "the item did not resolve to its reviewed revision");
            var instance = Object.Instantiate(e.prefab);
            var loadout = instance.AddComponent<CharacterLoadout>();
            var changed = new List<string>();
            loadout.Changed += changed.Add;
            Assert.IsTrue(loadout.Setup(instance.transform, e));
            Assert.AreEqual(s.free, loadout.Current, "defaultLoadout applies at Setup");
            Assert.IsTrue(loadout.Apply(s.carry));
            yield return null;
            var offset = loadout.SocketOffset(s.socket);
            Assert.AreEqual(1, offset.childCount);
            Assert.AreEqual(s.item, offset.GetChild(0).name);
            Assert.IsTrue(loadout.Apply(s.free));
            yield return null;
            Assert.AreEqual(0, offset.childCount);
            CollectionAssert.AreEqual(new[] { s.free, s.carry, s.free }, changed);
            ProofSpec.Detail(s.item + " on (1 item) then off (0); Changed " + string.Join(" -> ", changed));
            Object.Destroy(instance);
        }
    }
}
`;

/** The files the runner writes into the Unity project: { [relPath]: text }. */
export function proofFiles() {
  return {
    "Assets/PlayDreamsProof/PlayMode/ProofSpec.cs": SPEC_CS,
    "Assets/PlayDreamsProof/PlayMode/CharacterProofPlayTests.cs": PLAY_CS,
    "Assets/PlayDreamsProof/PlayMode/PlayDreams.Characters.Proof.PlayMode.asmdef": asmdef({
      name: PLAY_ASM,
      references: ["PlayDreams.Characters", "UnityEngine.TestRunner"],
      overrideReferences: true,
      precompiledReferences: ["nunit.framework.dll"],
      autoReferenced: false,
      defineConstraints: ["UNITY_INCLUDE_TESTS"],
    }),
    "Assets/PlayDreamsProof/EditMode/CharacterProofEditTests.cs": EDIT_CS,
    "Assets/PlayDreamsProof/EditMode/PlayDreams.Characters.Proof.EditMode.asmdef": asmdef({
      name: EDIT_ASM,
      references: [
        "PlayDreams.Characters",
        "PlayDreams.Characters.Editor",
        PLAY_ASM,
        "UnityEngine.TestRunner",
        "UnityEditor.TestRunner",
      ],
      includePlatforms: ["Editor"],
      overrideReferences: true,
      precompiledReferences: ["nunit.framework.dll"],
      autoReferenced: false,
      defineConstraints: ["UNITY_INCLUDE_TESTS"],
    }),
  };
}
