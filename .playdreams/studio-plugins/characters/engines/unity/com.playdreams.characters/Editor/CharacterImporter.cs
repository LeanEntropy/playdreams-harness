using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using UnityEditor;
using UnityEngine;

namespace PlayDreams.Characters.Editor
{
    public static class CharacterImporter
    {
        [MenuItem("Assets/PlayDreams/Import Character Manifest")]
        public static void ImportSelected()
        {
            Selection.activeObject = Import(AssetDatabase.GetAssetPath(Selection.activeObject));
        }

        [MenuItem("Assets/PlayDreams/Import Character Manifest (FBX)")]
        public static void ImportSelectedFbx()
        {
            Selection.activeObject = Import(AssetDatabase.GetAssetPath(Selection.activeObject), true);
        }

        public static void ImportBatch()
        {
            string[] args = Environment.GetCommandLineArgs();
            int index = Array.IndexOf(args, "-characterManifest");
            if (index < 0 || index + 1 >= args.Length)
                throw new ArgumentException("Supply -characterManifest Assets/.../manifest.json");
            Import(args[index + 1], Array.IndexOf(args, "-characterFbx") >= 0);
        }

        static void Verify(string source, string sha)
        {
            using (var stream = File.OpenRead(source))
            using (var hash = SHA256.Create())
            {
                string digest = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                if (digest != sha) throw new InvalidDataException("Digest mismatch for " + source);
            }
        }

        [MenuItem("Assets/PlayDreams/Preview Rig Draft")]
        public static void PreviewRig()
        {
            string path = AssetDatabase.GetAssetPath(Selection.activeObject);
            var models = ReadModels(path, false, true, out var entries);
            if (models.Count != 1) throw new InvalidDataException("Select a single rig draft.");
            var model = models[0];
            if (!Regex.IsMatch(model.revision ?? "", @"\Ar1-[a-f0-9]{64}\z"))
                throw new InvalidDataException("Expected a rig revision.");
            var assignments = entries[model.id]["humanoid"] as JArray;
            var child = entries[model.id]["spring"];
            if (child?.Type == JTokenType.Null)
            {
                Selection.activeGameObject = CreatePreview(model.prefab, assignments);
                return;
            }
            if (!(child is JObject spring) ||
                !Regex.IsMatch((string)spring["id"] ?? "", @"\Ar2-[a-f0-9]{64}\z") ||
                (string)spring["parent"] != model.revision ||
                (string)spring["glb"] != "sha256:" + model.sha256 ||
                !(spring["settings"] is JObject data))
                throw new InvalidDataException("Expected a matching spring revision.");

            var settings = data.ToObject<CharacterSpring.Settings>();
            var instance = CreatePreview(model.prefab, assignments);
            var component = Undo.AddComponent<CharacterSpring>(instance);
            component.revision = (string)spring["id"];
            component.parent = model.revision;
            component.glb = (string)spring["glb"];
            component.settings = settings;
            Selection.activeGameObject = instance;
        }

        static GameObject CreatePreview(GameObject prefab, JArray assignments)
        {
            var instance = UnityEngine.Object.Instantiate(prefab);
            instance.name = prefab.name;
            Undo.RegisterCreatedObjectUndo(instance, "Preview Rig Draft");
            if (assignments != null)
            {
                try { AttachAvatar(instance, assignments); }
                catch (Exception error)
                {
                    Debug.LogWarning("Skipping humanoid Avatar. " + error.Message, instance);
                }
            }
            return instance;
        }

        static void AttachAvatar(GameObject instance, JArray assignments)
        {
            // glTF node indices are not Transform traversal indices.
            var names = new HashSet<string>(StringComparer.Ordinal);
            var skeleton = new List<SkeletonBone>();
            foreach (var joint in instance.GetComponentsInChildren<Transform>(true))
            {
                if (!names.Add(joint.name))
                    throw new InvalidDataException("Duplicate transform " + joint.name);
                skeleton.Add(new SkeletonBone {
                    name = joint.name, position = joint.localPosition,
                    rotation = joint.localRotation, scale = joint.localScale
                });
            }

            var slots = HumanTrait.BoneName;
            var mapped = new HashSet<string>();
            var used = new HashSet<string>();
            var human = new List<HumanBone>();
            foreach (var row in assignments)
            {
                if (row["node"]?.Type == JTokenType.Null) continue;
                string slot = (string)row["slot"];
                string name = (string)row["name"];
                if (Array.IndexOf(slots, slot) < 0 || !mapped.Add(slot) ||
                    !names.Contains(name) || !used.Add(name))
                    throw new InvalidDataException($"Check mapping {slot} to {name}.");
                human.Add(new HumanBone {
                    humanName = slot, boneName = name,
                    limit = new HumanLimit { useDefaultValues = true }
                });
            }
            for (int i = 0; i < slots.Length; i++)
                if (HumanTrait.RequiredBone(i) && !mapped.Contains(slots[i]))
                    throw new InvalidDataException("Missing required slot " + slots[i]);

            var avatar = AvatarBuilder.BuildHumanAvatar(instance, new HumanDescription {
                human = human.ToArray(), skeleton = skeleton.ToArray(),
                upperArmTwist = .5f, lowerArmTwist = .5f, upperLegTwist = .5f, lowerLegTwist = .5f,
                armStretch = .05f, legStretch = .05f
            });
            if (!avatar || !avatar.isValid || !avatar.isHuman)
            {
                if (avatar) UnityEngine.Object.DestroyImmediate(avatar);
                throw new InvalidDataException("Check humanoid hierarchy and rest pose.");
            }
            avatar.name = instance.name + " Preview Avatar";
            Undo.RegisterCreatedObjectUndo(avatar, "Preview Rig Draft");
            var animator = instance.GetComponent<Animator>();
            if (!animator) animator = Undo.AddComponent<Animator>(instance);
            Undo.RecordObject(animator, "Preview Rig Draft");
            animator.avatar = avatar;
        }

        static CharacterEyeAtlas.Row[] Mask(JArray rows)
        {
            var mask = new CharacterEyeAtlas.Row[rows.Count];
            for (int i = 0; i < rows.Count; i++)
            {
                var row = rows[i];
                mask[i] = new CharacterEyeAtlas.Row {
                    pixel = (int)row[0], opacity = (double)row[1],
                    red = (double)row[2], green = (double)row[3], blue = (double)row[4]
                };
            }
            return mask;
        }

        static JObject ReadDocument(string source)
        {
            using (var reader = new BinaryReader(File.OpenRead(source)))
            {
                reader.BaseStream.Position = 12;
                int size = reader.ReadInt32();
                if (reader.ReadUInt32() != 0x4e4f534a || size < 2 || size > reader.BaseStream.Length - 20)
                    throw new InvalidDataException("Missing GLB JSON chunk.");
                return JObject.Parse(System.Text.Encoding.UTF8.GetString(reader.ReadBytes(size)));
            }
        }

        static bool HasJoint(JArray skins, int node)
        {
            foreach (var skin in skins)
                if (skin["joints"] is JArray joints)
                    foreach (var joint in joints)
                        if ((int)joint == node) return true;
            return false;
        }

        static CharacterHeadOffset.Binding ReadHead(JObject json)
        {
            var extras = json["extras"] as JObject;
            if (!(extras?["headOffset"] is JObject track)) return null;
            int node = (int)track["node"];
            int duration = (int)track["dur"];
            string take = (string)track["name"];
            if ((int)track["version"] != 1 || (int)track["fps"] != 100 ||
                duration < 1 || duration > 10 || string.IsNullOrEmpty(take) ||
                !(track["frames"] is JArray samples) || samples.Count != duration * 100 + 1 ||
                !(json["nodes"] is JArray nodes) || node < 0 || node >= nodes.Count ||
                !(json["skins"] is JArray skins) || !HasJoint(skins, node))
                throw new InvalidDataException("Invalid head track or joint.");

            var frames = new Quaternion[samples.Count];
            for (int i = 0; i < frames.Length; i++)
            {
                if (!(samples[i] is JArray q) || q.Count != 4)
                    throw new InvalidDataException("Expected xyzw head rotation.");
                var rotation = new Quaternion((float)q[0], (float)q[1], (float)q[2], (float)q[3]);
                if (!Mathf.Approximately(Quaternion.Dot(rotation, rotation), 1f))
                    throw new InvalidDataException("Expected unit head rotation.");
                frames[i] = rotation.normalized;
            }
            return new CharacterHeadOffset.Binding { node = node, take = take, frames = frames };
        }

        // CharacterEyeAtlas paints the lids into the albedo on the CPU, so the eye GLB's textures must
        // import readable. glTFast imports them non-readable by default; flip its importer setting.
        static void ReadableTextures(string source)
        {
            var importer = AssetImporter.GetAtPath(source);
            if (!importer) return;
            var settings = new SerializedObject(importer);
            var readable = settings.FindProperty("importSettings.texturesReadable");
            if (readable == null || readable.boolValue) return;
            readable.boolValue = true;
            settings.ApplyModifiedPropertiesWithoutUndo();
            importer.SaveAndReimport();
        }

        static CharacterEyeAtlas.Binding ReadAtlas(JObject json)
        {
            if (!(json["nodes"] is JArray nodes)) return null;
            for (int i = 0; i < nodes.Count; i++)
            {
                var extras = nodes[i]["extras"] as JObject;
                var atlas = extras?["eyeAtlas"] as JObject;
                if (!(atlas?["playback"] is JObject track)) continue;
                if ((int)track["version"] != 1 || (int)track["fps"] != 100)
                    throw new InvalidDataException("Unsupported eye track.");
                return new CharacterEyeAtlas.Binding {
                    node = i, nodeName = (string)nodes[i]["name"], take = (string)track["name"],
                    duration = (int)track["dur"], frames = track["frames"].ToObject<int[]>(),
                    left = Mask((JArray)atlas["left"]), right = Mask((JArray)atlas["right"])
                };
            }
            return null;
        }

        static List<CharacterCatalog.Entry> ReadModels(string path, bool useFbx, bool preview, out JObject entries)
        {
            if (!path.StartsWith("Assets/", StringComparison.Ordinal) ||
                !path.EndsWith("/manifest.json", StringComparison.Ordinal) ||
                path.Contains("\\") || path.Contains("/../"))
                throw new InvalidDataException("Select an exported manifest.json under Assets.");

            var root = path.Substring(0, path.LastIndexOf('/') + 1);
            var manifest = JObject.Parse(File.ReadAllText(path));
            entries = manifest["characters"] as JObject;
            // Schema 1 and 2 both import; the v2 fields (sockets, loadouts, springs, face) are optional.
            var schemaVersion = (int?)manifest["schemaVersion"];
            if ((schemaVersion != 1 && schemaVersion != 2) || entries == null ||
                ((bool?)manifest["draft"] ?? false) != preview)
                throw new InvalidDataException("Check the manifest version and use Preview Rig Draft only for rig drafts.");

            var models = new List<CharacterCatalog.Entry>();
            foreach (var property in entries.Properties())
            {
                string id = property.Name;
                var entry = property.Value;
                var file = entry["files"]["default"];
                string sha = (string)file["sha256"];
                string relative = id + "/" + id + "." + sha + ".glb";
                if (!Regex.IsMatch(id, @"\A[a-z][a-z0-9-]{0,47}\z") ||
                    !Regex.IsMatch(sha ?? "", @"\A[a-f0-9]{64}\z") ||
                    (string)file["path"] != relative || !(file["decoders"] is JArray codecs) || codecs.Count != 0)
                    throw new InvalidDataException("Invalid default GLB for " + id);

                string source = root + relative;
                Verify(source, sha);
                var document = ReadDocument(source);
                var atlas = ReadAtlas(document);
                var head = ReadHead(document);
                if (useFbx)
                {
                    source = Path.ChangeExtension(source, ".fbx");
                    Verify(source, File.ReadAllText(source + ".sha256").Trim());
                }
                if (atlas != null && !useFbx) ReadableTextures(source);
                var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(source);
                if (!prefab) throw new InvalidDataException("Check model import for " + source);
                var model = new CharacterCatalog.Entry {
                    id = id, revision = (string)entry["rev"], outfitRevision = (string)entry["outfitRev"],
                    eyeAtlas = atlas, headOffset = head, sha256 = sha, clips = entry["clips"].ToObject<string[]>(), prefab = prefab
                };
                if (schemaVersion == 2) ReadV2(model, entry, manifest["items"] as JObject, root);
                models.Add(model);
            }

            return models;
        }

        static Vector3 Vec3(JToken token)
        {
            if (!(token is JArray a) || a.Count != 3) throw new InvalidDataException("Expected [x, y, z].");
            return new Vector3((float)a[0], (float)a[1], (float)a[2]);
        }

        // v2 only: the reviewed sockets, loadouts, springs and face, as the manifest carries them (glTF
        // axes). CharacterLoadout and CharacterSpring validate them against the skeleton. A carried item
        // gets its prefab only when the manifest item matches the loadout's itemRev and its digest.
        static void ReadV2(CharacterCatalog.Entry model, JToken entry, JObject items, string root)
        {
            var sockets = new List<CharacterCatalog.Socket>();
            if (entry["sockets"] is JObject socketMap)
                foreach (var socket in socketMap.Properties())
                {
                    if (!(socket.Value["quat"] is JArray q) || q.Count != 4)
                        throw new InvalidDataException("Expected socket quat [x, y, z, w].");
                    sockets.Add(new CharacterCatalog.Socket {
                        name = socket.Name, bone = (string)socket.Value["bone"], position = Vec3(socket.Value["pos"]),
                        rotation = new Quaternion((float)q[0], (float)q[1], (float)q[2], (float)q[3])
                    });
                }
            model.sockets = sockets.ToArray();

            var loadouts = new List<CharacterCatalog.Loadout>();
            if (entry["loadouts"] is JObject loadoutMap)
                foreach (var loadout in loadoutMap.Properties())
                {
                    var rows = new List<CharacterCatalog.LoadoutItem>();
                    foreach (var row in loadout.Value["items"] as JArray ?? new JArray())
                    {
                        var item = new CharacterCatalog.LoadoutItem {
                            socket = (string)row["socket"], item = (string)row["item"], itemRev = (string)row["itemRev"]
                        };
                        item.prefab = ItemPrefab(items, item, root);
                        rows.Add(item);
                    }
                    loadouts.Add(new CharacterCatalog.Loadout {
                        name = loadout.Name, mode = (string)loadout.Value["mode"], items = rows.ToArray()
                    });
                }
            model.loadouts = loadouts.ToArray();
            model.defaultLoadout = (string)entry["defaultLoadout"];

            var springs = new List<CharacterCatalog.Spring>();
            foreach (var spring in entry["springs"] as JArray ?? new JArray())
            {
                var colliders = new List<CharacterCatalog.SpringCollider>();
                foreach (var c in spring["colliders"] as JArray ?? new JArray())
                    colliders.Add(new CharacterCatalog.SpringCollider {
                        bone = (string)c["bone"], radius = (float)c["radius"], offset = Vec3(c["offset"])
                    });
                springs.Add(new CharacterCatalog.Spring {
                    chain = spring["chain"].ToObject<string[]>(), stiffness = (float)spring["stiffness"],
                    damping = (float)spring["damping"], radius = (float)spring["radius"],
                    gravity = Vec3(spring["gravity"]), colliders = colliders.ToArray()
                });
            }
            model.springs = springs.ToArray();

            var clips = new List<CharacterCatalog.FaceClip>();
            foreach (var clip in entry["faceClips"] as JArray ?? new JArray())
                clips.Add(new CharacterCatalog.FaceClip {
                    name = (string)clip["name"], dur = (float)clip["dur"], path = (string)clip["path"],
                    sha256 = (string)clip["sha256"]
                });
            model.faceClips = clips.ToArray();
            if (entry["eyeAtlas"] is JObject eye)
                model.eyeAtlasFile = new CharacterCatalog.FileRef { path = (string)eye["path"], sha256 = (string)eye["sha256"] };
            if (entry["headOffset"] is JObject headRef)
                model.headOffsetRef = new CharacterCatalog.HeadOffsetRef {
                    take = (string)headRef["take"], joint = (string)headRef["joint"]
                };

            var extensions = new List<CharacterCatalog.ExtensionValues>();
            if (entry["extensions"] is JObject extensionMap)
                foreach (var extension in extensionMap.Properties())
                    if (extension.Value["values"] is JObject values)
                        extensions.Add(new CharacterCatalog.ExtensionValues {
                            id = extension.Name, valuesJson = values.ToString(Newtonsoft.Json.Formatting.None)
                        });
            model.extensions = extensions.ToArray();
        }

        static GameObject ItemPrefab(JObject items, CharacterCatalog.LoadoutItem row, string root)
        {
            if (items == null || !Regex.IsMatch(row.item ?? "", @"\A[a-z][a-z0-9-]{0,47}\z") ||
                !(items[row.item] is JObject meta) ||
                (string)meta["rev"] != row.itemRev) return null;
            string sha = (string)meta["sha256"], relative = (string)meta["path"];
            if (!Regex.IsMatch(sha ?? "", @"\A[a-f0-9]{64}\z") ||
                relative != "items/" + row.item + "." + sha + ".glb") return null;
            string source = root + relative;
            if (!File.Exists(source)) return null;
            Verify(source, sha);
            return AssetDatabase.LoadAssetAtPath<GameObject>(source);
        }

        static CharacterCatalog Import(string path, bool useFbx = false)
        {
            var models = ReadModels(path, useFbx, false, out _);
            var root = path.Substring(0, path.LastIndexOf('/') + 1);
            // Keep existing references intact across promotions and rollbacks.
            string target = root + "PlayDreamsCharacters.asset";
            var catalog = AssetDatabase.LoadAssetAtPath<CharacterCatalog>(target);
            if (!catalog)
            {
                if (File.Exists(target)) throw new IOException("Occupied catalog path " + target);
                catalog = ScriptableObject.CreateInstance<CharacterCatalog>();
                catalog.characters = models.ToArray();
                AssetDatabase.CreateAsset(catalog, target);
            }
            else
            {
                catalog.characters = models.ToArray();
                EditorUtility.SetDirty(catalog);
            }
            AssetDatabase.SaveAssetIfDirty(catalog);
            Debug.Log($"Imported {models.Count} characters into {target}", catalog);
            return catalog;
        }
    }
}
