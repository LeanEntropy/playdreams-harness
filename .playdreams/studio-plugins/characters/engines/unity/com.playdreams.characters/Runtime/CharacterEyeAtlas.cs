using System;
using UnityEngine;

namespace PlayDreams.Characters
{
    [DisallowMultipleComponent]
    public sealed class CharacterEyeAtlas : MonoBehaviour
    {
        [Serializable]
        public struct Row
        {
            public int pixel;
            public double opacity, red, green, blue;
        }

        [Serializable]
        public sealed class Binding
        {
            public int node, duration;
            public string nodeName, take;
            public Row[] left, right;
            public int[] frames;
        }

        Renderer head;
        Material original, local;
        Binding data;
        string slot;
        readonly Texture2D[] textures = new Texture2D[4];
        int current = -1;

        // Attach to the reviewed renderer. Never infer it from hierarchy order.
        public bool Bind(Binding binding, string textureProperty)
        {
            if (local || binding?.frames == null || binding.duration < 1 || binding.duration > 10 ||
                binding.frames.Length != binding.duration * 100 + 1 ||
                Array.Exists(binding.frames, bits => bits < 0 || bits > 3)) return false;
            var target = GetComponent<Renderer>();
            if (!target || target.sharedMaterials.Length != 1) return false;
            var material = target.sharedMaterial;
            if (!material || !material.HasProperty(textureProperty)) return false;
            var open = material.GetTexture(textureProperty) as Texture2D;
            if (!open || !open.isReadable || !Valid(binding.left, open) || !Valid(binding.right, open))
                return false;

            data = binding;
            head = target;
            slot = textureProperty;
            original = material;
            local = new Material(original);
            textures[0] = open;
            head.sharedMaterial = local;
            Open();
            return true;
        }

        static bool Valid(Row[] rows, Texture2D image)
        {
            return rows != null && rows.Length > 0 &&
                Array.TrueForAll(rows, row => row.pixel >= 0 && row.pixel < image.width * image.height);
        }

        public int Seek(double seconds)
        {
            if (!local || double.IsNaN(seconds) || double.IsInfinity(seconds)) return -1;
            double time = Math.Max(0, Math.Min(data.duration, seconds));
            int tick = (int)Math.Round(time * 100);
            if (tick / 100.0 > time) tick--;
            return Apply(data.frames[tick]);
        }

        public int Open() => local ? Apply(0) : -1;

        int Apply(int bits)
        {
            if (current == bits) return bits;
            if (!textures[bits])
            {
                var open = textures[0];
                var pixels = open.GetPixels32();
                if ((bits & 1) != 0) Blend(pixels, open.width, data.left);
                if ((bits & 2) != 0) Blend(pixels, open.width, data.right);
                var image = new Texture2D(open.width, open.height, TextureFormat.RGBA32, open.mipmapCount > 1, false);
                image.wrapModeU = open.wrapModeU;
                image.wrapModeV = open.wrapModeV;
                image.filterMode = open.filterMode;
                image.anisoLevel = open.anisoLevel;
                image.SetPixels32(pixels);
                image.Apply(true, true);
                textures[bits] = image;
            }
            local.SetTexture(slot, textures[bits]);
            return current = bits;
        }

        static byte Mix(byte value, double color, double opacity) =>
            (byte)Math.Round(value + (color - value) * opacity, MidpointRounding.ToEven);

        static void Blend(Color32[] pixels, int width, Row[] mask)
        {
            foreach (var row in mask)
            {
                // Masks start at top left. GetPixels32 starts at bottom left.
                int index = pixels.Length - (row.pixel / width + 1) * width + row.pixel % width;
                var p = pixels[index];
                pixels[index] = new Color32(Mix(p.r, row.red, row.opacity), Mix(p.g, row.green, row.opacity),
                    Mix(p.b, row.blue, row.opacity), p.a);
            }
        }

        public void Release()
        {
            if (head && local && head.sharedMaterial == local) head.sharedMaterial = original;
            if (local) Destroy(local);
            for (int i = 1; i < textures.Length; i++)
                if (textures[i]) Destroy(textures[i]);
            Array.Clear(textures, 0, textures.Length);
            local = original = null;
            head = null;
            data = null;
            current = -1;
        }

        void OnDestroy() => Release();
    }
}
