using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace PlayDreams.Characters.Editor
{
    /// <summary>
    /// Draws one still picture of the game's own prefab for the character studio, in a temporary preview
    /// scene. The studio calls it with a request file and reads the answer file. It changes no open
    /// scene, asset or Play mode itself. The game's own component also runs, and a change it makes to a
    /// shared asset or an open scene is reported instead of a picture (CharacterPreviewWatch).
    /// </summary>
    public static class CharacterPreview
    {
        public const int Version = 2;
        const int MaxSize = 2048;

        [Serializable]
        public sealed class Request
        {
            public int version;
            public string id, project, prefab, extension, values, clip, png;
            public float seconds;
            public int width, height;
            // Studio camera: metres, glTF axes, from the model's own origin. Empty: the whole prefab.
            public float[] eye, target;
        }

        [Serializable]
        public sealed class Result
        {
            public int version = Version;
            public string id = "", code = "", error = "", model = "", modelPath = "", clip = "", unity = "", pipeline = "";
            public bool ok;
            public string[] changed = new string[0];
            public float seconds;
            public int width, height;
            public long ms;
        }

        /// <summary>A failure the studio shows as it is.</summary>
        internal sealed class Refusal : Exception
        {
            public readonly string Code;
            public readonly string[] Changed;
            public Refusal(string code, string message, string[] changed = null) : base(message)
            {
                Code = code;
                Changed = changed ?? new string[0];
            }
        }

        /// <summary>
        /// A request is drawn once: `inPath` + ".claim" must not exist yet, so a call that is delivered
        /// again, or that the studio has given up, does nothing. The answer appears complete or not at all.
        /// </summary>
        public static void RenderFile(string inPath, string outPath)
        {
            try { using (new FileStream(inPath + ".claim", FileMode.CreateNew)) { } }
            catch (IOException) { return; }
            Request request = null;
            Result result;
            try
            {
                request = JsonUtility.FromJson<Request>(File.ReadAllText(inPath));
                result = Render(request);
            }
            catch (Exception error) { result = Failure(error); }
            result.id = request?.id ?? "";
            string part = outPath + ".part";
            File.WriteAllText(part, JsonUtility.ToJson(result));
            File.Move(part, outPath);
        }

        static Result Failure(Exception error)
        {
            var refusal = error as Refusal;
            return new Result {
                code = refusal?.Code ?? "RENDER", changed = refusal?.Changed ?? new string[0],
                error = refusal?.Message ?? error.GetType().Name + ": " + error.Message
            };
        }

        static Result Render(Request request)
        {
            var clock = Stopwatch.StartNew();
            if (request == null || request.version != Version || string.IsNullOrEmpty(request.png) ||
                request.width < 16 || request.height < 16 || request.width > MaxSize || request.height > MaxSize ||
                float.IsNaN(request.seconds) || float.IsInfinity(request.seconds) || request.seconds < 0)
                throw new Refusal("REQUEST", "The picture request is not valid.");
            // Before anything is loaded or run: the plugin's connection may lead to another open editor.
            if (!CharacterPreviewProject.IsOpen(request.project))
                throw new Refusal("WRONG_PROJECT", "The Unity editor that answered has another project open: " +
                    Path.GetFullPath(".") + ". Open this game in Unity and close the other editor, then try again.");
            if (EditorApplication.isCompiling || EditorApplication.isUpdating)
                throw new Refusal("COMPILING", "Unity is compiling or importing.");
            if (EditorApplication.isPlayingOrWillChangePlaymode)
                throw new Refusal("PLAYING", "Unity is in Play mode.");
            if ((request.prefab ?? "").Split('/').Contains(".."))
                throw new Refusal("NO_PREFAB", "The prefab path is not valid.");
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(request.prefab);
            if (!prefab) throw new Refusal("NO_PREFAB", request.prefab + " was not found.");

            var watch = new CharacterPreviewWatch(request.prefab);
            var result = new Result();
            byte[] picture = null;
            Exception failed = null;
            bool compile = ShaderUtil.allowAsyncCompilation;
            var scene = EditorSceneManager.NewPreviewScene();
            try
            {
                // Else the first picture shows Unity's blue placeholder instead of the material.
                ShaderUtil.allowAsyncCompilation = false;
                var root = (GameObject)PrefabUtility.InstantiatePrefab(prefab, scene);
                root.transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
                root.SetActive(true);
                Pose(request, root, result, out var model);
                Apply(request, root);
                CheckShaders(root);
                picture = Draw(request, scene, root, model, result);
            }
            catch (Exception error) { failed = error; }
            finally
            {
                EditorSceneManager.ClosePreviewScene(scene);
                ShaderUtil.allowAsyncCompilation = compile;
            }
            // Also after an error: a component may have changed something before it threw.
            var changed = watch.Changes();
            if (changed.Length > 0)
                throw new Refusal("CHANGED", "The game's component changed something that every copy shares.", changed);
            if (failed != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failed).Throw();
            File.WriteAllBytes(request.png, picture);
            result.ok = true;
            result.width = request.width;
            result.height = request.height;
            result.unity = Application.unityVersion;
            result.ms = clock.ElapsedMilliseconds;
            return result;
        }

        static void Pose(Request request, GameObject root, Result result, out CharacterPreviewModel model)
        {
            model = CharacterPreviewModel.Find(root);
            result.model = model.Digest;
            result.modelPath = model.Path;
            if (string.IsNullOrEmpty(request.clip)) return;
            var clip = model.Clip(request.clip, root);
            if (!clip) throw new Refusal("NO_CLIP", "The model in this prefab has no clip " + request.clip + ".");
            clip.SampleAnimation(model.Root, request.seconds);
            result.clip = clip.name;
            result.seconds = request.seconds;
        }

        static void Apply(Request request, GameObject root)
        {
            bool missing = false, found = false;
            foreach (var behaviour in root.GetComponentsInChildren<MonoBehaviour>(true))
            {
                if (!behaviour) { missing = true; continue; }
                if (!(behaviour is ICharacterExtension extension)) continue;
                try
                {
                    if (extension.ExtensionId != request.extension) continue;
                    found = true;
                    extension.Apply(request.values ?? "{}", request.seconds);
                }
                catch (Exception error)
                {
                    throw new Refusal("APPLY", behaviour.GetType().Name + " failed: " + error.GetType().Name + ": " + error.Message);
                }
            }
            if (!found) throw new Refusal("NO_COMPONENT", "The prefab has no component for " + request.extension + "." +
                (missing ? " One of its scripts is missing." : ""));
        }

        static void CheckShaders(GameObject root)
        {
            foreach (var renderer in root.GetComponentsInChildren<Renderer>())
                foreach (var material in renderer.sharedMaterials)
                    if (material && (ShaderUtil.ShaderHasError(material.shader) || material.shader.name == "Hidden/InternalErrorShader"))
                        throw new Refusal("SHADER", "The shader of the material " + material.name + " has an error.");
        }

        static byte[] Draw(Request request, Scene scene, GameObject root, CharacterPreviewModel model, Result result)
        {
            T Add<T>(string name) where T : Component
            {
                var made = new GameObject(name) { hideFlags = HideFlags.HideAndDontSave };
                SceneManager.MoveGameObjectToScene(made, scene);
                return made.AddComponent<T>();
            }
            var camera = Add<Camera>("Preview camera");
            Aim(camera, request, root, model);
            // The light follows the camera's side, so the character is lit from every angle.
            float side = camera.transform.eulerAngles.y;
            var key = Add<Light>("Preview light");
            key.type = LightType.Directional;
            key.intensity = 1.1f;
            key.transform.rotation = Quaternion.Euler(45, side + 30, 0);
            var fill = Add<Light>("Preview fill");
            fill.type = LightType.Directional;
            fill.intensity = .35f;
            fill.transform.rotation = Quaternion.Euler(20, side - 130, 0);

            camera.enabled = false;
            camera.scene = scene;
            camera.cameraType = CameraType.Preview;
            camera.fieldOfView = 32;
            camera.aspect = (float)request.width / request.height;
            camera.clearFlags = CameraClearFlags.SolidColor;
            camera.backgroundColor = new Color32(207, 205, 199, 255);
            camera.allowMSAA = false;
            // Twice the size, then halved: smooth edges without a multisampled target, which URP's
            // render request cannot resolve.
            var target = RenderTexture.GetTemporary(request.width * 2, request.height * 2, 24, RenderTextureFormat.ARGB32,
                RenderTextureReadWrite.sRGB, 1);
            target.filterMode = FilterMode.Bilinear;
            var flat = RenderTexture.GetTemporary(request.width, request.height, 0, RenderTextureFormat.ARGB32,
                RenderTextureReadWrite.sRGB, 1);
            var pixels = new Texture2D(request.width, request.height, TextureFormat.RGB24, false);
            var active = RenderTexture.active;
            // Without this the open scene's ambient light and fog would reach the picture.
            bool own = Unsupported.SetOverrideLightingSettings(scene);
            try
            {
                if (own)
                {
                    RenderSettings.ambientMode = AmbientMode.Flat;
                    RenderSettings.ambientLight = new Color(.5f, .5f, .49f);
                    RenderSettings.fog = false;
                }
                camera.targetTexture = target;
                var pipeline = GraphicsSettings.currentRenderPipeline;
                result.pipeline = pipeline ? pipeline.GetType().Name : "Built-in";
                var ask = new RenderPipeline.StandardRequest { destination = target };
                if (pipeline && RenderPipeline.SupportsRenderRequest(camera, ask)) RenderPipeline.SubmitRenderRequest(camera, ask);
                else camera.Render();
                Graphics.Blit(target, flat);
                RenderTexture.active = flat;
                pixels.ReadPixels(new Rect(0, 0, request.width, request.height), 0, 0);
                pixels.Apply();
                var colours = pixels.GetPixels32();
                if (colours.All(c => c.Equals(colours[0])))
                    throw new Refusal("BLANK", "Unity drew nothing: the picture has one flat colour.");
                return pixels.EncodeToPNG();
            }
            finally
            {
                if (own) Unsupported.RestoreOverrideLightingSettings();
                RenderTexture.active = active;
                camera.targetTexture = null;
                RenderTexture.ReleaseTemporary(target);
                RenderTexture.ReleaseTemporary(flat);
                UnityEngine.Object.DestroyImmediate(pixels);
            }
        }

        static void Aim(Camera camera, Request request, GameObject root, CharacterPreviewModel model)
        {
            var bounds = new Bounds();
            bool any = false;
            foreach (var renderer in root.GetComponentsInChildren<Renderer>())
            {
                if (any) bounds.Encapsulate(renderer.bounds);
                else bounds = renderer.bounds;
                any = true;
            }
            if (!any) throw new Refusal("BLANK", "The prefab has nothing to draw.");
            float size = Mathf.Max(bounds.size.magnitude, .001f);
            Vector3 eye, target;
            if (request.eye?.Length == 3 && request.target?.Length == 3)
            {
                eye = model.ToWorld(new Vector3(request.eye[0], request.eye[1], request.eye[2]));
                target = model.ToWorld(new Vector3(request.target[0], request.target[1], request.target[2]));
            }
            else
            {
                target = bounds.center;
                eye = target + model.ToWorldDirection(new Vector3(.82f, .22f, .53f)) * size * 2.05f;
            }
            if ((eye - target).sqrMagnitude < 1e-10f) throw new Refusal("REQUEST", "The camera has no direction.");
            camera.transform.position = eye;
            camera.transform.LookAt(target);
            float away = Vector3.Distance(eye, bounds.center);
            camera.nearClipPlane = Mathf.Max(away - size * 2, away * .01f, .001f);
            camera.farClipPlane = away + size * 4;
        }
    }
}
