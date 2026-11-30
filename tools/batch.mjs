#!/usr/bin/env node
/**
 * Batch converter: every .glb in a folder -> DLS 19 ball textures.
 *
 * Written for CI. A phone can't chew through 25 ball models, but a GitHub Actions
 * runner can in seconds, and the result is one small zip instead of 300 MB of GLBs.
 *
 *   node tools/batch.mjs <indir> [-o outdir] [--size 1024] [--projection equirect]
 */
import { readdir, mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import { loadModel, imageBytes } from '../lib/glb.js';
import { bake, encodePNG, PROJECTIONS } from '../lib/bake.js';
import { decodePNG } from '../lib/png.js';
import { buildBallPack } from '../lib/dls.js';

const args = process.argv.slice(2);
if (!args.length) {
  console.error('usage: node tools/batch.mjs <indir> [-o outdir] [--size N] [--projection NAME]');
  process.exit(2);
}

const opt = (names, fallback) => {
  for (const n of names) {
    const i = args.indexOf(n);
    if (i !== -1 && args[i + 1]) return args[i + 1];
  }
  return fallback;
};

const inDir = args[0];
const outDir = opt(['-o', '--out'], 'out');
const size = Number(opt(['--size'], 1024));
const projection = opt(['--projection'], 'equirect');

if (!PROJECTIONS[projection]) {
  console.error(`unknown projection "${projection}"`);
  process.exit(2);
}

await mkdir(outDir, { recursive: true });

const files = (await readdir(inDir)).filter((f) => extname(f).toLowerCase() === '.glb');
if (!files.length) {
  console.error(`no .glb files in ${inDir}`);
  process.exit(1);
}

console.log(`Converting ${files.length} model(s) -> ${projection}, ${size}px\n`);

const aspect = PROJECTIONS[projection].aspect;
const width = size;
const height = Math.max(1, Math.round(size * aspect));

const results = [];
const failures = [];

for (const file of files) {
  const path = join(inDir, file);
  const name = basename(file, extname(file));
  try {
    const raw = await readFile(path);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const model = await loadModel(ab);

    // Pick the base-colour texture (first material with a texture wins).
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
      for (const [i, mat] of model.materials.entries()) {
        if (mat.textureIndex !== null) textures.set(i, texture);
      }
    }

    const t0 = Date.now();
    const result = bake({
      primitives: model.primitives,
      materials: model.materials,
      textures,
      width,
      height,
      projection,
      supersample: 2,
      fillHoles: 12,
      opaque: true,
    });
    const ms = Date.now() - t0;

    const png = encodePNG(result.data, result.width, result.height);
    const outName = `${name}.png`;
    await writeFile(join(outDir, outName), png);

    results.push({
      source: file,
      output: outName,
      triangles: model.triangleCount,
      sourceTexture: texture ? `${texture.width}x${texture.height}` : null,
      width: result.width,
      height: result.height,
      coverage: Number(result.coverage.toFixed(3)),
      bytes: png.length,
      ms,
    });
    console.log(`  ok   ${file.padEnd(52)} ${String(model.triangleCount).padStart(6)} tris  ${Math.round(result.coverage * 100)}%  ${ms}ms`);
  } catch (err) {
    failures.push({ source: file, error: err.message });
    console.error(`  FAIL ${file}: ${err.message}`);
  }
}

// Contact sheet so every ball can be eyeballed on one page.
const cols = Math.min(6, results.length) || 1;
const cell = 256;
const rows = Math.ceil((results.length || 1) / cols);
const sheet = new Uint8ClampedArray(cols * cell * rows * cell * 4);
for (let i = 0; i < results.length; i++) {
  const png = new Uint8Array(await readFile(join(outDir, results[i].output)));
  let img;
  try { img = decodePNG(png); } catch { continue; }
  const cx = (i % cols) * cell;
  const cy = Math.floor(i / cols) * cell;
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x / cell) * img.width));
      const sy = Math.min(img.height - 1, Math.floor((y / cell) * img.height));
      const si = (sy * img.width + sx) * 4;
      const di = ((cy + y) * cols * cell + (cx + x)) * 4;
      sheet[di] = img.data[si];
      sheet[di + 1] = img.data[si + 1];
      sheet[di + 2] = img.data[si + 2];
      sheet[di + 3] = 255;
    }
  }
}
await writeFile(join(outDir, 'contact-sheet.png'), encodePNG(sheet, cols * cell, rows * cell));

const manifest = {
  tool: 'KJSMA batch',
  created: new Date().toISOString(),
  projection,
  size: `${width}x${height}`,
  converted: results.length,
  failed: failures.length,
  install: 'Android/obb/com.firsttouchgames.dls3/',
  note: 'DLS 19 renders its own ball mesh; only the painted texture is replaced.',
  balls: results,
  failures,
};
await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

// Single deliverable: one pack, no loose files to juggle on a phone.
const entries = [];
for (const r of results) {
  entries.push({ name: r.output, data: new Uint8Array(await readFile(join(outDir, r.output))) });
}
entries.push({ name: 'contact-sheet.png', data: new Uint8Array(await readFile(join(outDir, 'contact-sheet.png'))) });
entries.push({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
await writeFile(join(outDir, 'dls-ball-pack.zip'), buildBallPack(entries));

console.log(`\n${results.length} converted, ${failures.length} failed`);
console.log(`pack: ${join(outDir, 'dls-ball-pack.zip')}`);
if (failures.length) process.exitCode = 1;
