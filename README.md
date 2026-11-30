# KJSMA — GLB → DLS 19 ball converter

Converts a `.glb` / `.gltf` ball model into a flat texture that Dream League Soccer 19
can use, and helps you get that texture into the game's OBB safely.

Everything runs locally in the browser. No uploads, no build step, no `npm install`.

```bash
npm run dev     # http://localhost:5173
npm test        # 30 checks, no dependencies
```

## Getting it on the web

The app is fully static (no build step, no server logic), so it can be published as-is.

1. Repo **Settings → Pages**
2. **Source:** *Deploy from a branch*
3. **Branch:** `main`, folder `/ (root)` → **Save**

A minute later it is live at `https://<user>.github.io/Kjsma/`.

Nothing needs compiling, so this works immediately. The included
`.github/workflows/pages.yml` is an alternative for Actions-based deploys; it's manual-only
because it fails until Pages is enabled in settings.

To use it locally instead, `npm run dev` serves the same files on port 5173.

## The important caveat, stated up front

**DLS 19 does not load custom ball meshes.** The game renders its own sphere and only
swaps the texture painted on it. So a GLB converter cannot transfer a model's shape,
seam layout or panel geometry — only the *surface artwork*.

This tool does the honest version of that job: it takes your model, works out what is
painted at every point on its surface, and re-projects that into a flat image the game
can wrap around its own sphere. If your GLB's idea of "up" or its UV layout differs from
DLS's, the artwork will look rotated or mirrored in game — use the live preview to check
before exporting.

## What it does

1. **Reads the GLB** — parses glTF 2.0 directly (GLB chunks, `.gltf` + data URIs,
   external `.bin`, interleaved buffers, node transform hierarchies).
2. **Re-projects the surface** — for each output texel it works out the direction on the
   sphere, then samples the model's texture at whatever UV maps there. This means
   mismatched UV layouts are corrected rather than copied.
3. **Previews it on a real sphere** — WebGL2, so you see exactly how the game will wrap it.
4. **Exports** — a PNG, or a ball pack `.zip` with a manifest and install notes.
5. **Patches the OBB** — optional, offset-safe, see below.

### Projections

| Projection | Size | Use when |
|---|---|---|
| `equirect` | 2:1 (1024×512) | Default. Most texels per unit of ball surface. |
| `squareSphere` | 1:1 (1024×1024) | The game slot only accepts square textures. |
| `uvAtlas` | 1:1 | You already have a game-ready atlas and just want the flat image back. |

## OBB tool: what is and isn't safe

The DLS 19 expansion file is `main.<ver>.com.firsttouchgames.dls3.obb`.

- It is **not a zip**. It starts with the magic `\x00KPX` (DLS 20+ uses `\x01KPX`).
- It is a custom First Touch Games container with **no public index specification**.

Because the index format isn't documented, this tool deliberately does not pretend to
parse it. Guessing the table layout and rewriting it is how people end up with a 300 MB
file the game refuses to load. Instead:

- **Finding textures** — it scans for image signatures (PNG, JPEG, DDS, KTX) rather than
  trusting an index. Assets are copied into these archives verbatim, so this works across
  game versions. A 300 MB OBB scans in about half a second.
- **Writing a texture** — only *in place*, and only at the **same byte length**. Every
  offset in the archive stays exactly where it was, so an unknown index stays valid.
  The tool pads your PNG automatically with an ancillary `tEXt` chunk (ignored by
  decoders) to reach the slot size exactly.

If a texture can't fit its slot, the tool refuses and says so instead of corrupting the
file. Back up your original OBB. Always.

## Putting the OBB on GitHub

This was the original question, and the short answer is: **don't commit it.**

| Limit | Value |
|---|---|
| Max single file in a repo | 100 MB |
| Push refused outright | 2 GB |
| Recommended repo size | ~1 GB |
| Max per release asset | 2 GB (10 assets per release) |

The DLS 19 OBB is 250–300 MB, so it fails the first rule. Use a **release asset**:

```bash
gh release create dls19-obb --title "DLS 19 OBB" --notes "Custom ball pack"
gh release upload dls19-obb main.109.com.firsttouchgames.dls3.obb
```

It then has a stable download URL and never enters git history:

```
https://github.com/<you>/<repo>/releases/download/dls19-obb/main.109.com.firsttouchgames.dls3.obb
```

Alternatives, in order of preference:

- **Split into parts** — `split -b 90M file.obb obb.part.` then `cat obb.part.* > file.obb`.
  Fixes the per-file limit but not the repo size one.
- **Git LFS** — free tier is 1 GB storage + 1 GB/month bandwidth, so a single OBB nearly
  exhausts it. Poor for a public link.

The Install guide tab in the app has the full walkthrough including phone-side placement.

## CLI

```bash
node tools/cli.mjs ball.glb --size 1024 --projection equirect -o ball.png
node tools/cli.mjs ball.glb --pack ballpack.zip --json
```

## Layout

```
index.html          UI
app.js              controller
app/viewer.js       WebGL2 sphere preview
lib/glb.js          glTF/GLB parser + world-space triangles
lib/bake.js         projection, rasterisation, hole filling, PNG writer
lib/dls.js          KPX detection, asset carving, in-place patching, zip builder
lib/png.js          inflate + PNG decoder (for verification and previews)
lib/store.js        IndexedDB wrapper for large files
tools/cli.mjs       headless conversion
tools/server.mjs    static server
tests/run.mjs       test suite
```

The PNG writer uses stored (uncompressed) deflate blocks so the library stays
dependency-free; output files are larger than libpng would produce but decode identically
everywhere.

## Which games actually let you replace the ball *mesh*

This matters if your goal is "my own ball shape", not just "my own ball texture".

| Game | Platform | Offline mods | Ball mesh replaceable |
|---|---|---|---|
| FIFA 14/15/16 | PC | yes | **yes** — `ball_X.rx3` + `ball_X_textures.rx3` via Creation Master 16 |
| PES 2021 / Football Life | PC | yes | **yes** — `ball.fpk` (FPK/FMDL) via Sider Ball Server |
| FIFA Mobile / eFootball Mobile | Android | no (online) | no — assets are server-driven |
| **DLS 19** | **Android** | **yes** | **unproven** — see below |

FIFA and PES are both PC titles. On Android with offline mods, DLS 19 is essentially the
only candidate, and no public ball-mesh replacement exists for it — every published DLS mod
is kits, logos, faces, textures or rosters.

Whether that is because nobody cracked it, or because DLS draws balls procedurally and
only reads textures, is an open question. The **OBB tool › "Probe for 3D geometry"** button
settles it for your specific build. It looks for:

- known model magics (FMDL, foxfpk, glTF, MDL5, BMD0)
- runs of 16-bit values small enough to be triangle indices — for random bytes the odds of
  384 consecutive values landing under 4096 are about 0.0625^384, so a hit is meaningful
- whether those indices form a *closed surface* (each edge shared by two triangles), which
  filters out coincidental matches in noise
- a matching float32 vertex array immediately before the indices, and its stride

On a synthetic 120 MB container it takes ~1 s, finds a planted 1617-vertex mesh at the
exact byte offset, and reports nothing on texture-only data. Run it on your own OBB and
the verdict tells you which project you are actually doing.

## Limitations

- Draco / Meshopt compressed GLBs are rejected with instructions — decompress first.
- JPEG and KTX embedded textures are not decoded; PNG is. Un-textured models fall back to
  flat material colour, which is rarely useful for a ball.
- `uvAtlas` and `squareSphere` are approximations; check the preview.
- Ball art stored compressed inside a PAK, rather than as a standalone PNG, cannot be
  replaced by this tool.
