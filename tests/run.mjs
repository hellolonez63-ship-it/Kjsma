import assert from 'node:assert/strict';
import { loadModel, imageBytes } from '../lib/glb.js';
import { bake, encodePNG, modelBounds, PROJECTIONS } from '../lib/bake.js';
import { decodePNG } from '../lib/png.js';
import { detectContainer, scanAssets, patchInPlace, diffRanges, buildBallPack, padPNGToLength } from '../lib/dls.js';
import { buildFixtureGLB } from '../tools/make-fixture.mjs';

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
};

const glb = buildFixtureGLB({ size: 128 });
const ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);

console.log('\nglb');
const model = await loadModel(ab);

await test('parses JSON + BIN chunks', () => {
  assert.equal(model.json.asset.version, '2.0');
  assert.ok(model.primitives.length === 1);
});

await test('counts triangles', () => {
  assert.ok(model.triangleCount > 2000, `got ${model.triangleCount}`);
});

await test('transforms positions into world space', () => {
  const { center, radius } = modelBounds(model.primitives);
  assert.ok(Math.abs(center[0]) < 1e-6 && Math.abs(center[1]) < 1e-6);
  assert.ok(radius > 0.09 && radius < 0.12, `radius ${radius}`);
});

await test('finds embedded PNG bytes', () => {
  const bytes = imageBytes(model, 0);
  assert.ok(bytes && bytes.length > 100);
  const png = decodePNG(bytes);
  assert.equal(png.width, 128);
  assert.equal(png.height, 64);
});

console.log('\nbake');
const tex = decodePNG(imageBytes(model, 0));
const textures = new Map([[0, { ...tex, wrapS: 10497, wrapT: 10497 }]]);

for (const projection of Object.keys(PROJECTIONS)) {
  await test(`bakes ${projection} with full coverage`, () => {
    const out = bake({
      primitives: model.primitives,
      materials: model.materials,
      textures,
      width: 256,
      height: Math.round(256 * (projection === 'equirect' ? 0.5 : 1)),
      projection,
      supersample: 2,
      fillHoles: 2,
    });
    assert.equal(out.width, 256);
    assert.ok(out.coverage > 0.9, `coverage ${out.coverage.toFixed(3)}`);
  });
}

await test('baked pixels come from the source texture, not black', () => {
  const out = bake({
    primitives: model.primitives,
    materials: model.materials,
    textures,
    width: 256,
    height: 128,
    projection: 'equirect',
    supersample: 1,
    fillHoles: 2,
  });
  let red = 0, blue = 0, dark = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    const r = out.data[i], b = out.data[i + 2], a = out.data[i + 3];
    if (a < 250) continue;
    if (r > 150) red++;
    else if (b > 150) blue++;
    else if (r < 20 && b < 20) dark++;
  }
  assert.ok(red > 100, `red texels ${red}`);
  assert.ok(blue > 100, `blue texels ${blue}`);
  assert.equal(dark, 0, 'no unwritten black texels left inside the ball');
});

await test('alpha is forced opaque on request', () => {
  const out = bake({
    primitives: model.primitives,
    materials: model.materials,
    textures,
    width: 64, height: 32, projection: 'equirect', supersample: 1, fillHoles: 1, opaque: true,
  });
  for (let i = 3; i < out.data.length; i += 4) assert.equal(out.data[i], 255);
});

await test('uvAtlas reproduces the source texture pixel-for-pixel', () => {
  const out = bake({
    primitives: model.primitives,
    materials: model.materials,
    textures,
    width: tex.width, height: tex.height,
    projection: 'uvAtlas', supersample: 1, fillHoles: 0, opaque: true,
  });
  let same = 0, total = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    total++;
    if (Math.abs(out.data[i] - tex.data[i]) < 12
      && Math.abs(out.data[i + 1] - tex.data[i + 1]) < 12
      && Math.abs(out.data[i + 2] - tex.data[i + 2]) < 12) same++;
  }
  assert.ok(same / total > 0.98, `matched ${((same / total) * 100).toFixed(1)}%`);
});

await test('equirect reprojection puts a UV marker at its analytic position', async () => {
  // Rebuild the fixture with a single yellow dot painted at UV (0.25, 0.5), then
  // predict where that dot must land: u = 0.5 + atan2(z, x) / 2pi.
  const markerGLB = buildFixtureGLB({ size: 256, markerUV: [0.25, 0.5] });
  const mab = markerGLB.buffer.slice(markerGLB.byteOffset, markerGLB.byteOffset + markerGLB.byteLength);
  const mModel = await loadModel(mab);
  const mTex = decodePNG(imageBytes(mModel, 0));
  const mTextures = new Map([[0, { ...mTex, wrapS: 10497, wrapT: 10497 }]]);

  const prim = mModel.primitives[0];
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < prim.uvs.length / 2; i++) {
    const du = prim.uvs[i * 2] - 0.25;
    const dv = prim.uvs[i * 2 + 1] - 0.5;
    const d = du * du + dv * dv;
    if (d < bestD) { bestD = d; best = i; }
  }
  const x = prim.positions[best * 3];
  const z = prim.positions[best * 3 + 2];
  const expectedU = 0.5 + Math.atan2(z, x) / (2 * Math.PI);

  // Marker = the only texel with high red AND green (the yellow dot).
  const out = bake({
    primitives: mModel.primitives, materials: mModel.materials, textures: mTextures,
    width: 512, height: 256, projection: 'equirect', supersample: 2, fillHoles: 4, opaque: true,
  });
  let bestCol = -1;
  let bestScore = -Infinity;
  for (let y = 0; y < out.height; y++) {
    for (let x2 = 0; x2 < out.width; x2++) {
      const i = (y * out.width + x2) * 4;
      const score = Math.min(out.data[i], out.data[i + 1]) - out.data[i + 2];
      if (score > bestScore) { bestScore = score; bestCol = x2; }
    }
  }
  const actualU = bestCol / out.width;
  assert.ok(bestScore > 100, `marker not found (score ${bestScore})`);
  assert.ok(Math.abs(actualU - expectedU) < 0.02,
    `marker at ${actualU.toFixed(3)}, analytic prediction ${expectedU.toFixed(3)}`);
});

await test('equirect unwrap leaves no empty column at the 180 degree seam', () => {
  // The map wraps around, so a naive rasteriser drops the triangles that straddle
  // u=0/1 and leaves a visible bald stripe. Every column must receive texels.
  const out = bake({
    primitives: model.primitives, materials: model.materials, textures,
    width: 256, height: 128, projection: 'equirect', supersample: 1, fillHoles: 0, opaque: true,
  });
  const columnHits = new Array(out.width).fill(0);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      if (out.data[(y * out.width + x) * 4 + 3] >= 250) columnHits[x]++;
    }
  }
  const weakest = columnHits.indexOf(Math.min(...columnHits));
  assert.ok(Math.min(...columnHits) > 0, `column ${weakest} is empty — seam unwrap failed`);
});

await test('edge bleed closes the pole singularity', () => {
  // Exactly one line of the map is the pole, so the top row can never be reached by
  // rasterisation alone; a few dilation passes are what make the image fully solid.
  const out = bake({
    primitives: model.primitives, materials: model.materials, textures,
    width: 256, height: 128, projection: 'equirect', supersample: 1, fillHoles: 8, opaque: true,
  });
  let transparent = 0;
  for (let i = 3; i < out.data.length; i += 4) if (out.data[i] < 250) transparent++;
  assert.equal(transparent, 0, `${transparent} transparent texels remain`);
});

console.log('\npng');
await test('PNG round-trips exactly', () => {
  const src = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < src.length; i++) src[i] = (i * 37) % 256;
  const encoded = encodePNG(src, 4, 4);
  const decoded = decodePNG(encoded);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);
  assert.deepEqual(Array.from(decoded.data), Array.from(src));
});

console.log('\ndls');
await test('detects KPX 2019 containers', () => {
  const bytes = new Uint8Array(64);
  bytes.set([0x00, 0x4b, 0x50, 0x58]);
  assert.equal(detectContainer(bytes).format, 'kpx');
  bytes[0] = 0x01;
  assert.equal(detectContainer(bytes).versionByte, 1);
});

await test('rejects a zip wrapper as an OBB', () => {
  const bytes = new Uint8Array(64);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  assert.equal(detectContainer(bytes).format, 'zip');
});

await test('carves PNGs out of a container by signature', () => {
  const png = encodePNG(new Uint8ClampedArray(8 * 8 * 4).fill(200), 8, 8);
  const container = new Uint8Array(64 + png.length + 64);
  container.set([0x00, 0x4b, 0x50, 0x58]);
  container.set(png, 64);
  const assets = scanAssets(container, { minSize: 16 });
  assert.equal(assets.length, 1);
  assert.equal(assets[0].type, 'png');
  assert.equal(assets[0].width, 8);
  assert.equal(assets[0].size, png.length);
});

await test('in-place patch preserves file size and touches only the slot', () => {
  const original = new Uint8Array(128);
  original.set([0x00, 0x4b, 0x50, 0x58]);
  const repl = new Uint8Array(32).fill(7);
  const { bytes } = patchInPlace(original, 32, 32, repl);
  assert.equal(bytes.length, original.length);
  const ranges = diffRanges(original, bytes);
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].start, 32);
  assert.equal(ranges[0].length, 32);
});

await test('refuses a size-changing patch', () => {
  const original = new Uint8Array(128);
  assert.throws(() => patchInPlace(original, 32, 32, new Uint8Array(16)), /Size mismatch/);
});

await test('ball pack zip contains manifest and texture', () => {
  const enc = new TextEncoder();
  const zip = buildBallPack([
    { name: 'ball.png', data: new Uint8Array([1, 2, 3, 4]) },
    { name: 'manifest.json', data: enc.encode('{"name":"test"}') },
  ]);
  const text = new TextDecoder().decode(zip);
  assert.ok(text.includes('ball.png'));
  assert.ok(text.includes('manifest.json'));
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
});

await test('pads a PNG to an exact slot size and it still decodes', () => {
  const src = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < src.length; i++) src[i] = (i * 11) % 256;
  const png = encodePNG(src, 8, 8);
  const target = png.length + 37;
  const { png: padded, padded: added } = padPNGToLength(png, target);
  assert.equal(padded.length, target);
  assert.equal(added, 37);
  const decoded = decodePNG(padded);
  assert.equal(decoded.width, 8);
  assert.deepEqual(Array.from(decoded.data), Array.from(src));
});

await test('padded PNG then patches into a fixed slot', () => {
  const src = new Uint8ClampedArray(8 * 8 * 4).fill(90);
  const png = encodePNG(src, 8, 8);
  const slot = png.length + 20;
  const { png: padded } = padPNGToLength(png, slot);
  const obb = new Uint8Array(100 + slot + 100);
  const original = new Uint8Array(obb);
  const { bytes } = patchInPlace(obb, 100, slot, padded);
  assert.equal(bytes.length, original.length);
  const ranges = diffRanges(original, bytes);
  assert.ok(ranges.every((r) => r.start >= 100 && r.start + r.length <= 100 + slot));
});

await test('refuses to pad when the texture is bigger than the slot', () => {
  const png = encodePNG(new Uint8ClampedArray(8 * 8 * 4), 8, 8);
  assert.throws(() => padPNGToLength(png, 20), /slot is only|too small/);
});

// Run the mesh probe suite from the same entry point.
await import('./probe.mjs');
await import('./stream.mjs');
await import('./batch.mjs');
await import('./ui.mjs');

console.log(`\n${passed} core checks passed${process.exitCode ? ' (with failures)' : ''}\n`);
