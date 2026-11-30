# models/

Drop `.glb` ball models here. The **Convert ball models** workflow picks them up on push,
converts each one to a DLS 19 ball texture, and publishes `dls-ball-pack.zip` as a release.

You can also run it by hand: **Actions → Convert ball models → Run workflow**, and pick the
projection and output size.

These are DLS 19 *textures*, not meshes. DLS renders its own ball geometry, so mods replace
the painted ball art, not the model. See `../docs/why-no-uasset.md` for what would be needed
to replace an actual mesh.

Large binaries: keep this folder to models you actually want converted. Anything committed
here is in the repo history forever, so prefer uploading a handful at a time.
