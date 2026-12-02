# The Real Juggle ball experiments

These scripts are experimental and are not a DLS 19 model converter.

- `juggle-pack.mjs` generates OBJ and matching PNG pairs from simple GLB inputs: `node tools/juggle-pack.mjs <glb-folder> <output-folder>`. The original models are not included in this repository. It intentionally rejects structures it cannot handle.
- `juggle_unity6_test.py` rebuilds a specific Unity 6 `data.unity3d` after checking its SHA-256. Install UnityPy, Pillow and their texture encoding dependencies such as etcpak in a Python environment, then run `python tools/juggle_unity6_test.py <original-data.unity3d> <UVBall.obj> <ball.png> <output.unity3d> [--lite]`. Lite mode uses a 512x512 ETC1 texture with mipmaps; its source must be opaque.

The Unity bundle experiment changes a shared mesh and only the WorldCup2022 texture. Other ball variants may have mismatched UVs/textures. A user reported slow loading with both versions and a crash after one or two minutes with the lite version; the cause has not been established. A repacked-original diagnostic bundle was prepared but its on-device result is not yet known. These scripts do not establish runtime correctness or stability. Keep original files and back up saves before testing; modified APKs require signing and compatible split installation.

Game files, generated bundles and model packs are not committed. Do not use the Unity script on a different source bundle.
