import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { scanTexturesInFile, patchToBlob, verifyPatch, findIndexRunsInFile, probeFile, readAt } from '../lib/stream.js';
import { encodePNG } from '../lib/bake.js';
import { decodePNG } from '../lib/png.js';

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

// Node 18+ has Blob and Response, which is what the browser path uses.
const tmp = '/tmp/kjsma-stream-test.bin';

console.log('\nstreaming');

await test('finds PNGs across chunk boundaries without loading the file', async () => {
  // Three PNGs spaced so that at least one straddles a small chunk boundary.
  // Textured, not solid: a solid fill now compresses below the 256-byte
  // spacer-image guard, which is exactly what that guard is for.
  // Per-pixel pseudo-random noise: incompressible, so each PNG is a realistic few KB.
  // A solid or smoothly varying fill compresses to ~150 bytes and would not exercise
  // the chunked scan the way real ball art does.
  const tex = (seed) => {
    const px = new Uint8ClampedArray(32 * 32 * 4);
    let s = seed * 7919 + 13;
    for (let i = 0; i < 32 * 32 * 4; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      px[i] = (s >> 13) & 0xff;
    }
    for (let i = 0; i < 32 * 32; i++) px[i * 4 + 3] = 255;
    return encodePNG(px, 32, 32);
  };
  const pngs = [1, 2, 3].map(tex);
  const gap = 5000;
  const total = 1000 + pngs.reduce((s, p) => s + p.length + gap, 0);
  const buf = new Uint8Array(total);
  let off = 1000;
  const offsets = [];
  for (const p of pngs) {
    buf.set(p, off);
    offsets.push(off);
    off += p.length + gap;
  }
  await writeFile(tmp, buf);
  const blob = new Blob([buf]);

  const assets = await scanTexturesInFile(blob, { chunkSize: 4096 });
  const pngAssets = assets.filter((a) => a.type === 'png');
  assert.equal(pngAssets.length, 3, `found ${pngAssets.length} PNGs, expected 3`);
  for (const expected of offsets) {
    assert.ok(pngAssets.some((a) => a.offset === expected), `missed offset ${expected}`);
  }
  for (const a of pngAssets) {
    assert.equal(a.width, 32);
    assert.equal(a.height, 32);
  }
  await unlink(tmp);
});

await test('reported PNG sizes are exact', async () => {
  const px = new Uint8ClampedArray(16 * 16 * 4);
  let sd = 12345;
  for (let i = 0; i < 16 * 16 * 4; i++) {
    sd = (sd * 1103515245 + 12345) & 0x7fffffff;
    px[i] = (sd >> 13) & 0xff;
  }
  for (let i = 0; i < 16 * 16; i++) px[i * 4 + 3] = 255;
  const png = encodePNG(px, 16, 16);
  const buf = new Uint8Array(256 + png.length + 256);
  buf.set(png, 256);
  const blob = new Blob([buf]);
  const assets = await scanTexturesInFile(blob, { chunkSize: 8192 });
  const a = assets.find((x) => x.offset === 256);
  assert.ok(a, 'PNG not found');
  assert.equal(a.size, png.length, `size ${a.size} vs ${png.length}`);
});

await test('patchToBlob keeps total size and changes only the slot', async () => {
  const original = new Uint8Array(10000);
  for (let i = 0; i < original.length; i++) original[i] = i & 0xff;
  const blob = new Blob([original]);

  const repl = new Uint8Array(128).fill(0xab);
  const patched = patchToBlob(blob, 4096, repl.length, repl);
  assert.equal(patched.size, original.length, 'size changed');

  const result = await verifyPatch(blob, patched, 4096, repl.length);
  assert.equal(result.changed, repl.length, `changed ${result.changed} bytes`);
  assert.ok(result.sameTotalSize);

  // Bytes outside the slot must be byte-identical.
  const before = await readAt(blob, 0, 4096);
  const after = await readAt(patched, 0, 4096);
  assert.deepEqual(Array.from(after), Array.from(before));
  const tailBefore = await readAt(blob, 4224, 1000);
  const tailAfter = await readAt(patched, 4224, 1000);
  assert.deepEqual(Array.from(tailAfter), Array.from(tailBefore));
});

await test('patchToBlob refuses a size change', async () => {
  const blob = new Blob([new Uint8Array(1000)]);
  assert.throws(() => patchToBlob(blob, 100, 200, new Uint8Array(100)), /Size mismatch/);
});

await test('streaming probe finds a planted closed mesh across chunks', async () => {
  const rings = 32, seg = 48, row = seg + 1;
  const nv = (rings + 1) * row;
  const stride = 24;
  const size = 400_000;
  const bytes = new Uint8Array(size);
  let seed = 9;
  for (let i = 0; i < size; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    bytes[i] = (seed >> 16) & 0xff;
  }

  const vertStart = 100_000;
  const dv = new DataView(bytes.buffer);
  for (let v = 0; v < nv; v++) {
    const y = Math.floor(v / row), x = v % row;
    const theta = (y / rings) * Math.PI, phi = (x / seg) * Math.PI * 2;
    dv.setFloat32(vertStart + v * stride, Math.sin(theta) * Math.cos(phi) * 0.112, true);
    dv.setFloat32(vertStart + v * stride + 4, Math.cos(theta) * 0.112, true);
    dv.setFloat32(vertStart + v * stride + 8, Math.sin(theta) * Math.sin(phi) * 0.112, true);
  }
  const tris = [];
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < seg; x++) {
      const a = y * row + x, b = a + 1, c = a + row, d = c + 1;
      tris.push(a, c, b, b, c, d);
    }
  }
  const idxStart = vertStart + nv * stride;
  tris.forEach((v, i) => dv.setUint16(idxStart + i * 2, v, true));

  const blob = new Blob([bytes]);
  const result = await probeFile(blob, { chunkSize: 64 * 1024 });
  assert.ok(result.meshesWithVertexData > 0, `no mesh found (runs=${result.indexBuffers})`);
  const found = result.meshes.find((m) => Math.abs(m.offset - idxStart) < 64);
  assert.ok(found, `expected a mesh near ${idxStart}, got ${result.meshes.map((m) => m.offset).join(',')}`);
  assert.equal(found.stride, 24, `stride ${found.stride}`);
  assert.equal(found.vertexCount, nv, `vertexCount ${found.vertexCount}`);
});

await test('streaming probe reports none on texture-only data', async () => {
  const px2 = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    px2[i * 4] = (i * 3) & 0xff;
    px2[i * 4 + 1] = (i * 7) & 0xff;
    px2[i * 4 + 2] = (i * 13) & 0xff;
    px2[i * 4 + 3] = 255;
  }
  const png = encodePNG(px2, 64, 64);
  const noise = new Uint8Array(200_000);
  let seed = 3;
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    noise[i] = (seed >> 16) & 0xff;
  }
  const buf = new Uint8Array(png.length + noise.length);
  buf.set(png, 0);
  buf.set(noise, png.length);
  const result = await probeFile(new Blob([buf]), { chunkSize: 64 * 1024 });
  assert.equal(result.meshesWithVertexData, 0, `false positive: ${result.meshesWithVertexData}`);
});

console.log(`\n${passed} streaming checks passed\n`);
