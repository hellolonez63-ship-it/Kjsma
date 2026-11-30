# Why there is no `.uasset`, and what an Epic account actually unlocks

## The short version

An Epic account gets you **Unreal Engine's source and binaries**. It does not get you a
`.uasset` for someone else's game, and it cannot be driven from this repo's automation.

## What an API key is not

There is no public "Epic API key" that cooks assets. The keys that exist are:

| Credential | What it unlocks | Helps here? |
|---|---|---|
| Epic account + GitHub org link | Access to `EpicGames/UnrealEngine` source, official `ghcr.io/epicgames/*` images | Only if you build the engine yourself |
| Unreal Engine EULA acceptance | Legal right to use the editor | Required, but not automation |
| `UE4-Access`-style container token | Pulling official UE Linux images | Needs a paid/registered account **and** still needs a full project |

The `ghcr.io/epicgames/unreal-engine` image exists, but it is **private**. Pulling it needs
credentials tied to an Epic account that has accepted the EULA, and the image is tens of GB.

## The disk/time problem

Even with credentials, cooking is not feasible on a standard GitHub-hosted runner:

- `ubuntu-latest` gives roughly **14 GB** of usable disk and **6 hours**
- A UE 4.26 source build needs on the order of **100 GB** of working space and hours of compile
- GitHub Actions does not let you attach a larger ephemeral disk to a hosted runner

You could use a self-hosted runner with a big disk. That is a real option, but it means
maintaining a machine — which is the same problem as "just use a PC".

## The part nobody mentions

Cooking is the *easy* half. For PES 2021 Mobile specifically:

1. The game ships **AES-encrypted paks**, and the **Android keys differ from the PC keys**
2. The community-proven method requires placing the asset at the **exact original path**,
   cooked with the **exact engine version** (4.26)
3. The game may use a **customised engine build**, where a stock-cooked asset is rejected
   because it lacks engine-level properties the game expects
4. There may be **integrity checks** on the pak itself

So "cook a GLB into a StaticMesh" is the beginning of a chain, not the end of one. Each link
needs a desktop toolchain: FModel/CUE4Parse to extract, UAssetGUI to edit, UnrealPak to
repack, and the correct AES key.

## What actually works without a PC

Everything in this repo targets one thing: **replacing the painted ball texture**, which is
what DLS 19 mods actually are. DLS draws its own ball mesh, so a texture swap changes how the
ball looks without touching geometry.

That is not a consolation prize — it is the entire scope of ball modding that has ever worked
on the Android version of that game.

### Pipeline

```
25 GLBs in Drive
      |
      v  (GitHub Actions, ~600 ms per ball)
tools/batch.mjs  ->  1024x512 equirect PNG per ball
      |
      v
dls-ball-pack.zip  (textures + contact sheet + manifest)
      |
      v  (phone: no 300 MB buffering, see lib/stream.js)
Convert tab -> pick slot -> patch OBB -> download
      |
      v
Android/obb/com.firsttouchgames.dls3/
```

## If you later get access to a PC

The honest path, in order:

1. Install UE **4.26** (not 5.x — the version must match the game)
2. Import the GLB, set metres, fix winding, single material
3. Cook for **Android** with the content path matching the original asset
4. Extract the original pak with the correct AES key to learn the exact object path
5. Repack with UnrealPak, test on a device with a backup of the original OBB

Steps 4 and 5 are where most attempts fail, and they are the steps no tool can do for you
without the key and a reference asset from the game.
