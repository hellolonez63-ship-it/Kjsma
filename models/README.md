# models/

**No `.glb` files are committed here.** Your Drive library is 1000+ files and several GB;
committing that would bloat git history permanently and blow the workspace limit. The
workflow downloads what it needs at run time instead.

## How to convert

**Actions → Convert balls from Drive → Run workflow.**

| Input | Meaning |
|---|---|
| `folder_id` | A Drive folder ID. Leave empty to use `manifest.txt`. |
| `projection` | `equirect` (2:1, best texel use), `squareSphere`, or `uvAtlas` |
| `size` | Output width: 512 / 1024 / 2048 |
| `limit` | Convert only the first N models. Use `5` for a quick trial. |

The job downloads the models, converts them, and publishes `dls-ball-pack.zip` as a
release. The zip contains the textures, a contact sheet, and a manifest.

## manifest.txt

For precise control, list `<drive-file-id> <name>` one per line in `manifest.txt`.
Files must be shared as **anyone with the link**, or `gdown` gets an HTML login page
instead of the file — the fetch step checks the `glTF` magic and fails loudly if so.

Nothing binary is committed, and `models/*.glb` is gitignored so a local fetch can't
sneak into a commit.
