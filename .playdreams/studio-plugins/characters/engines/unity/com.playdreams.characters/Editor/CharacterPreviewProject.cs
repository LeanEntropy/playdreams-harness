using System;
using System.IO;

namespace PlayDreams.Characters.Editor
{
    static class CharacterPreviewProject
    {
        /// <summary>
        /// Whether `path` leads to the open project, however it is spelled: other case, slashes, or through
        /// a link. A new file in the project's own Temp folder must be there too.
        /// </summary>
        public static bool IsOpen(string path)
        {
            if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path)) return false;
            string mark = "Temp/PlayDreamsPreview-" + Guid.NewGuid().ToString("N");
            try
            {
                Directory.CreateDirectory("Temp");
                using (new FileStream(mark, FileMode.CreateNew)) { }
                return File.Exists(Path.Combine(path, mark));
            }
            finally { File.Delete(mark); }
        }
    }
}
