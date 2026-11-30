#!/usr/bin/env node
/**
 * KJSMA CLI — convert a GLB ball model to a DLS 19 texture without a browser.
 *
 *   node tools/cli.mjs ball.glb --projection equirect --size 1024 -o ball.png
 *   node tools/cli.mjs ball.glb --pack ballpack.zip
 */
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { loadModel, imageBytes } from '../lib/glb.js';
import { bake, encodePNG, PROJECTIONS, modelBounds } from '../lib/bake.js';
import { decodePNG } from '../lib/png.js';
import { buildBallPack } from '../lib/dls.js';

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(`KJSMA — GLB → DLS 19 ball texture

Usage
  node tools/cli.mjs <model.glb> [options]

Options
  -o, --out <file>         Output PNG (default: <model>-<projection>.png)
  --pack <file>            Also write a ball pack .zip
  --projection <name>      ${Object.keys(PROJECTIONS).join(' | ')} (default: equirect)
  --size <px>              Width in pixels (default: 1024)
  --supersample <1-4>      Anti-aliasing (default: 2)
  --no-opaque              Keep alpha channel
  --fill <px>              Edge bleed passes (default: 12)
  --json                   Print a machine-readable summary
`);
  process.exit(0);
}

const input = args[0];
const opt = (names, fallback) => {
  for (const name of names) {
    const i = args.indexOf(name);
    if (i !== -1 && args[i + 1]) return args[i + 1];
  }
  return fallback;
};
const flag = (name) => args.includes(name);

const projection = opt(['--projection', '-p'], 'equirect');
if (!PROJECTIONS[projection]) {
  console.error(`Unknown projection "${projection}". Choose: ${Object.keys(PROJECTIONS).join(', ')}`);
  process.exit(1);
}

const size = Number(opt(['--size', '-s'], 1024));
const supersample = Number(opt(['--supersample'], 2));
const fillHoles = Number(opt(['--fill'], 12));
const opaque = !flag('--no-opaque');
const outPath = opt(['-o', '--out'], null);
const packPath = opt(['--pack'], null);

const file = await readFile(input);
const ab = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);

const model = await loadModel(ab, {
  fetchFn: async (url) => {
    // External .bin / images resolve relative to the model file on disk.
    const data = await readFile(new URL(url, `file://${input}`));
    return { ok: true, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
  },
});

let texture = null;
for (const mat of model.materials) {
  if (mat.textureIndex === null) continue;
  const tex = model.textures[mat.textureIndex];
  if (!tex || tex.imageIndex === null) continue;
  const bytes = imageBytes(model, tex.imageIndex);
  if (!bytes) continue;
  try {
    texture = { ...decodePNG(bytes), wrapS: tex.wrapS, wrapT: tex.wrapT };
    break;
  } catch { /* not a PNG we can read */ }
}

const textures = new Map();
if (texture) {
  for (const [i, mat] of model.materials.entries()) if (mat.textureIndex !== null) textures.set(i, texture);
}

const aspect = PROJECTIONS[projection].aspect;
const width = size;
const height = Math.max(1, Math.round(size * aspect));

const started = Date.now();
const result = bake({
  primitives: model.primitives,
  materials: model.materials,
  textures,
  width,
  height,
  projection,
  supersample,
  fillHoles,
  opaque,
});
const ms = Date.now() - started;

const png = encodePNG(result.data, result.width, result.height);
const base = basename(input).replace(/\.(glb|gltf)$/i, '');
const target = outPath || `${base}-${projection}-${width}.png`;
await writeFile(target, png);

const manifest = {
  tool: 'KJSMA',
  created: new Date().toISOString(),
  source: basename(input),
  projection,
  width: result.width,
  height: result.height,
  coverage: Number(result.coverage.toFixed(4)),
  sourceTexture: texture ? `${texture.width}x${texture.height}` : null,
  radiusCm: Number((modelBounds(model.primitives).radius * 100).toFixed(2)),
};

if (packPath) {
  const entries = [
    { name: `${base}.png`, data: png },
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
  ];
  await writeFile(packPath, buildBallPack(entries));
}

if (flag('--json')) {
  console.log(JSON.stringify({ ...manifest, triangles: model.triangleCount, bytes: png.length, ms, out: target }, null, 2));
} else {
  console.log(`GLB        ${basename(input)}`);
  console.log(`Triangles  ${model.triangleCount.toLocaleString()}`);
  console.log(`Texture    ${texture ? `${texture.width}×${texture.height}` : 'none (flat colour)'}`);
  console.log(`Baked      ${result.width}×${result.height} ${projection}, ${Math.round(result.coverage * 100)}% coverage, ${ms} ms`);
  console.log(`Output     ${target} (${png.length.toLocaleString()} bytes)`);
  if (packPath) console.log(`Pack       ${packPath}`);
  for (const w of model.warnings) console.log(`Warning    ${w}`);
}
