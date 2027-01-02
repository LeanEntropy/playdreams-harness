using System.Collections;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace PlayDreams.Characters.Tests
{
    public sealed class CharacterRuntimeTests
    {
        static Transform Chain(out Transform tip)
        {
            var root = new GameObject("Root").transform;
            var parent = root;
            tip = null;
            for (int i = 1; i <= 3; i++)
            {
                tip = new GameObject("Strand" + i).transform;
                tip.SetParent(parent, false);
                tip.localPosition = i == 1 ? Vector3.zero : new Vector3(0, 0.1f, 0);
                parent = tip;
            }
            return root;
        }

        [UnityTest]
        public IEnumerator SpringStepsInLateUpdateAndRestoresWhenDisabled()
        {
            var root = Chain(out var tip);
            var rest = tip.localRotation;
            var spring = root.gameObject.AddComponent<CharacterSpring>();
            spring.settings = new CharacterSpring.Settings {
                joints = new[] { "Strand1", "Strand2", "Strand3" }, lengths = new[] { 0.1f, 0.1f, 0.1f },
                stiffness = 900, damping = 32, gravity = 2
            };
            Assert.IsTrue(spring.Bind());
            float moved = 0;
            for (int frame = 0; frame < 30; frame++)
            {
                root.position += new Vector3(0.02f, 0, 0);
                yield return null;
                moved = Mathf.Max(moved, spring.TipOffset(0).magnitude);
            }
            Assert.Greater(moved, 1e-3f, "the chain lags the moving root");
            Assert.Greater(Quaternion.Angle(rest, tip.localRotation), 0.01f);
            spring.enabled = false;
            Assert.AreEqual(0f, Quaternion.Angle(rest, tip.localRotation), 1e-3f);
            Object.Destroy(root.gameObject);
        }

        [UnityTest]
        public IEnumerator LoadoutSwapsLeaveOneItemAfterTheFrame()
        {
            var character = new GameObject("Hope");
            var hand = new GameObject("R_Hand").transform;
            hand.SetParent(character.transform, false);
            var item = new GameObject("LanternModel");
            var loadout = character.AddComponent<CharacterLoadout>();
            var carry = new CharacterCatalog.LoadoutItem {
                socket = "hand_R", item = "lantern", itemRev = "sha256:" + new string('1', 64), prefab = item
            };
            Assert.IsTrue(loadout.Setup(character.transform, new CharacterCatalog.Entry {
                sockets = new[] { new CharacterCatalog.Socket { name = "hand_R", bone = "R_Hand", rotation = Quaternion.identity } },
                loadouts = new[] { new CharacterCatalog.Loadout { name = "Carry", mode = "carry", items = new[] { carry } } }
            }));
            Assert.IsTrue(loadout.Apply("Carry"));
            Assert.IsTrue(loadout.Apply("Carry"));
            yield return null;
            Assert.AreEqual(1, loadout.SocketOffset("hand_R").childCount);
            Object.Destroy(character);
            Object.Destroy(item);
        }
    }
}
