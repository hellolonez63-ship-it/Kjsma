# DLS 19 ball format experiments

These are research tools, **not a validated DLS mod or OBB patcher**. Keep the original APK and OBB backed up. No in-game test has established that generated files load or display correctly.

## Experimental FTTM candidate

After `npm install`, run:

```sh
node tools/dls19_ftm_candidate.mjs original/ball.ftm winter.glb candidate.ftm
python3 tools/dls19_ftm_inspect.py candidate.ftm
```

The writer rejects any original template except the exact researched `ball.ftm` (SHA-256 `b89841a352bd6f0aacb3d03fb5be86b3f3fd6100b9b33d14fa47b6fccdf47fd4`). It uses meshoptimizer and preserves UV seams while reducing the source to 360 triangles, fixes inward-facing input, and writes inferred packed position, normal, UV and tangent data. It preserves the original template's other bytes, including bounds and material metadata. Those fields, the encoding, tangent conventions, and the UV orientation have not been confirmed against the game. Geometry checks do not establish engine compatibility. The script creates a new output and will not overwrite an existing file.

## Experimental FTC4 candidates

Install Python dependencies (e.g. `python3 -m pip install Pillow etcpak texture2ddecoder`) and run:

```sh
python3 tools/dls19_ftc_candidate.py winter.png original-ball-dir new-output-dir
```

The input PNG must use the same UVs as the source GLB. The supplied Winter PNG was extracted from the GLB. The tool checks the 12 original FTC templates; creates ETC1 RGB with matching dimensions, full mip chains and zlib wrapping; then decodes the top mip as a check. The field at FTC offset 8 is **inferred** from the separately compressed top mip, not confirmed by the game. The diffuse-like maps receive the Winter image; normal maps are neutral, and material-like maps use an approximate constant sampled from an original map. These are placeholders, not authentic Winter normal/material maps. Map roles, color channels, texture orientation and all-matches behavior need runtime validation.

Generated diffuse FTC files are significantly larger compressed than the original slots. Do **not** insert them into an OBB by blindly overwriting fixed slots. A safe KPX rebuild or a proven index update is still required, along with compatibility testing; no modified OBB is produced here.
