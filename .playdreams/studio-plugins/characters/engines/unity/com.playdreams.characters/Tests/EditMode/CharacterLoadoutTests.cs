using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace PlayDreams.Characters.Tests
{
    public sealed class CharacterLoadoutTests
    {
        const string Rev = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
        GameObject character, lantern;
        Transform hand;
        CharacterLoadout loadout;

        [SetUp]
        public void Build()
        {
            character = new GameObject("Hope");
            var hips = new GameObject("Hips").transform;
            hips.SetParent(character.transform, false);
            hand = new GameObject("R_Hand").transform;
            hand.SetParent(hips, false);
            lantern = new GameObject("LanternModel");
            loadout = character.AddComponent<CharacterLoadout>();
        }

        [TearDown]
        public void Free()
        {
            Object.DestroyImmediate(character);
            Object.DestroyImmediate(lantern);
        }

        CharacterCatalog.Entry Entry(GameObject prefab = null, string bone = "R_Hand", string fallback = null) =>
            new CharacterCatalog.Entry {
                sockets = new[] { new CharacterCatalog.Socket {
                    name = "hand_R", bone = bone, position = new Vector3(0.1f, 0.2f, 0.3f), rotation = Quaternion.identity
                } },
                loadouts = new[] {
                    new CharacterCatalog.Loadout { name = "Lantern walk", mode = "carry", items = new[] {
                        new CharacterCatalog.LoadoutItem { socket = "hand_R", item = "lantern", itemRev = Rev, prefab = prefab }
                    } },
                    new CharacterCatalog.Loadout { name = "Free", mode = "free", items = new CharacterCatalog.LoadoutItem[0] }
                },
                defaultLoadout = fallback
            };

        [Test]
        public void SetupAddsOneSocketPerSpecAtTheConvertedOffset()
        {
            Assert.IsTrue(loadout.Setup(character.transform, Entry(lantern)));
            var socket = hand.Find("Socket_hand_R");
            Assert.IsNotNull(socket);
            var offset = socket.Find("Offset");
            Assert.AreSame(offset, loadout.SocketOffset("hand_R"));
            // glTFast imports mirror X: glTF (0.1, 0.2, 0.3) is Unity (-0.1, 0.2, 0.3).
            Assert.AreEqual(new Vector3(-0.1f, 0.2f, 0.3f), offset.localPosition);
            Assert.AreEqual("", loadout.Current);
        }

        [Test]
        public void ApplyPlacesTheCarriedItemAndAnnouncesIt()
        {
            var seen = new List<string>();
            loadout.Changed += name => seen.Add(name);
            Assert.IsTrue(loadout.Setup(character.transform, Entry(lantern)));
            Assert.IsTrue(loadout.Apply("Lantern walk"));
            var offset = loadout.SocketOffset("hand_R");
            Assert.AreEqual(1, offset.childCount);
            Assert.AreEqual("lantern", offset.GetChild(0).name);
            Assert.AreEqual("Lantern walk", loadout.Current);
            Assert.IsTrue(loadout.Apply("Free"));
            Assert.AreEqual(0, offset.childCount);
            CollectionAssert.AreEqual(new[] { "Lantern walk", "Free" }, seen);
        }

        [Test]
        public void UnresolvedItemsAndUnknownLoadoutsChangeNothing()
        {
            Assert.IsTrue(loadout.Setup(character.transform, Entry(null, "R_Hand", "Free")));
            Assert.AreEqual("Free", loadout.Current, "defaultLoadout applies at setup");
            Assert.IsFalse(loadout.Apply("Lantern walk"), "the item did not resolve to the reviewed revision");
            Assert.IsFalse(loadout.Apply("Rowing"));
            Assert.IsFalse(loadout.Apply(null));
            Assert.AreEqual("Free", loadout.Current);
        }

        [Test]
        public void SetupRefusesMissingBonesBadNamesAndDuplicateSockets()
        {
            Assert.IsFalse(loadout.Setup(character.transform, Entry(lantern, "Missing")));
            Assert.IsNull(hand.Find("Socket_hand_R"));
            var bad = Entry(lantern);
            bad.sockets[0].name = "Hand R";
            Assert.IsFalse(loadout.Setup(character.transform, bad));
            var twice = Entry(lantern);
            twice.sockets = new[] { twice.sockets[0], twice.sockets[0] };
            Assert.IsFalse(loadout.Setup(character.transform, twice));
            var wrongMode = Entry(lantern);
            wrongMode.loadouts[1].mode = "rowing";
            Assert.IsFalse(loadout.Setup(character.transform, wrongMode));
            Assert.IsFalse(loadout.Apply("Lantern walk"));
            Assert.AreEqual(0, hand.childCount);
        }

        [Test]
        public void SetupAgainReplacesTheSockets()
        {
            Assert.IsTrue(loadout.Setup(character.transform, Entry(lantern)));
            Assert.IsTrue(loadout.Setup(character.transform, Entry(lantern)));
            Assert.AreEqual(1, hand.childCount);
        }
    }
}
