# Fixture authoring

The host allowlists bake_tint and export_fbx for reviewed local inputs. The offline lantern.py script creates original geometry in Blender 5.3 using only primitives. Use a fresh background process with --background --factory-startup --python-exit-code 1 --python blender/lantern.py in a disposable package copy. It resets the scene and writes fixtures/lantern.glb. Review changed bytes and update fixture metadata and trust pins before release.

The offline bake_tint.py check uses Blender's bundled NumPy and image decoder. It accepts only the fixed inputs described in INTEGRATION.md and creates result.bin exclusively. The test adapter is restricted to trusted local inputs.

The offline export_fbx.py worker reads model.glb and writes result.fbx in a fresh isolated stage. See INTEGRATION.md for the fixture check and limitations.

The isolated split_parts worker uses face_identity.py on trusted single-atlas inputs. See INTEGRATION.md for the open-cut limits and offline check.

The edit_rig worker changes the rest pose of a joint, renames or reparents a joint, adds one bone or a connected chain, or removes an unused leaf to a private draft. It compares mesh samples and all original bones except the joint receiving a rest edit after reimport. See INTEGRATION.md for selection and bind-space limits.
