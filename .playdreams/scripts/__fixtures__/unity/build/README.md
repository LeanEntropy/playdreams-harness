# Unity build samples

Recorded from Unity 6000.7.0f1 on Windows, in a throwaway project, with

    Unity.exe -batchmode -quit -projectPath <dir> -activeBuildProfile "<Assets/….asset>" -build <file> -logFile <log>

Changed afterwards: user paths are replaced by `C:/unity-b2`, and the logs keep only their compile,
build and exit lines.

| File | Unity's exit code | What it shows |
|---|---|---|
| `success.log` | 0 | A Windows build: `<name>.exe`, `<name>_Data/`, `UnityPlayer.dll` and more |
| `apk-named-aab.log` | 0 | `-build Game.aab` with "Build App Bundle" off: Unity wrote an **APK** into `Game.aab` |
| `no-profile.log` | 1 | `-buildTarget win64 -build` without a profile: refused |
| `compile-error.log` | 1 | No "Build Finished" line |
| `il2cpp-missing.log` | **0** | A failed build. A module is missing |
| `keystore-password.log` | **0** | A failed build. A custom keystore without passwords |
| `player-start.log` | – | The built program's own log. `UnloadTime` comes after the first scene is loaded |
| `player-exception.log` | – | The same, with an exception in `Start()` |

`android-profile.asset` and `windows-profile.asset` are profiles as Unity writes them.

**What a build changes in the project it builds:** the first profile build changed
`ProjectSettings/MultiplayerManager.asset` and added `ProjectSettings/Packages/`. Every Android build
wrote `.utmp/` and `build/` in the project folder. That is why unity-build.mjs builds in a copy.
