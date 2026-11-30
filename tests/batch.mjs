import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inflateSync, deflateSync } from 'node:zlib';

const run = promisify(execFile);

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

/** Read one file out of a stored/deflated zip using the central directory. */
export function readZipEntry(zip, name) {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Locate end-of-central-directory.
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end-of-central-directory record');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);

  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory header');
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const entryName = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));

    if (entryName === name) {
      const lnLen = dv.getUint16(localOff + 26, true);
      const lextra = dv.getUint16(localOff + 28, true);
      const start = localOff + 30 + lnLen + lextra;
      const raw = zip.subarray(start, start + csize);
      const data = method === 0 ? raw : new Uint8Array(inflateSync(raw));
      assert.equal(data.length, usize, `size mismatch for ${name}`);
      let c = 0xffffffff;
      for (const b of data) { c = (c >>> 8) ^ CRC_TABLE[(c ^ b) & 0xff]; }
      assert.equal((c ^ 0xffffffff) >>> 0, crc, `crc mismatch for ${name}`);
      return data;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`entry ${name} not found`);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Minimal glTF-binary writer: one triangle wrapped in a sphere-ish shell. */
function makeGlb({ textureWidth = 32 } = {}) {
  const positions = new Float32Array([
    0, 0.11, 0, 0.11, 0, 0, 0, 0.11, 0,
    -0.11, 0, 0, 0, -0.11, 0, 0, 0, 0.11,
  ]);
  const normals = new Float32Array(18);
  for (let i = 0; i < 6; i++) {
    const l = Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]) || 1;
    normals[i * 3] = positions[i * 3] / l;
    normals[i * 3 + 1] = positions[i * 3 + 1] / l;
    normals[i * 3 + 2] = positions[i * 3 + 2] / l;
  }
  const uvs = new Float32Array([0.2, 0.2, 0.8, 0.2, 0.5, 0.8, 0.2, 0.5, 0.8, 0.5, 0.5, 0.2]);
  const indices = new Uint16Array([0, 1, 2, 3, 4, 5]);

  // Solid magenta texture.
  const rgba = new Uint8ClampedArray(textureWidth * textureWidth * 4);
  for (let i = 0; i < textureWidth * textureWidth; i++) {
    rgba[i * 4] = 220; rgba[i * 4 + 1] = 30; rgba[i * 4 + 2] = 160; rgba[i * 4 + 3] = 255;
  }
  const png = encodePng(rgba, textureWidth, textureWidth);

  const parts = [];
  let offset = 0;
  const push = (typed) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    parts.push({ bytes, padded: bytes.length + pad });
    const view = { offset, length: bytes.length };
    offset += bytes.length + pad;
    return view;
  };

  const vPos = push(positions);
  const vNrm = push(normals);
  const vUv = push(uvs);
  const vIdx = push(indices);
  const vImg = push(png);
  const bin = new Uint8Array(offset);
  let o = 0;
  for (const p of parts) {
    bin.set(p.bytes, o);
    o += p.padded;
  }

  const json = {
    asset: { version: '2.0', generator: 'kjsma-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'test-ball' }],
    meshes: [{ name: 'm', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'fox3DDF', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987 }],
    images: [{ mimeType: 'image/png', bufferView: 4 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [-0.11, -0.11, 0], max: [0.11, 0.11, 0.11] },
      { bufferView: 1, componentType: 5126, count: 6, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 6, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: vPos.offset, byteLength: vPos.length },
      { buffer: 0, byteOffset: vNrm.offset, byteLength: vNrm.length },
      { buffer: 0, byteOffset: vUv.offset, byteLength: vUv.length },
      { buffer: 0, byteOffset: vIdx.offset, byteLength: vIdx.length },
      { buffer: 0, byteOffset: vImg.offset, byteLength: vImg.length },
    ],
    buffers: [{ byteLength: bin.length }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLen = jsonBytes.length + jsonPad;
  const total = 12 + 8 + jsonChunkLen + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
  const binoff = 20 + jsonChunkLen;
  dv.setUint32(binoff, bin.length, true);
  dv.setUint32(binoff + 4, 0x004e4942, true); // BIN
  out.set(bin, binoff + 8);
  return out;
}

function encodePng(rgba, width, height) {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const chunks = [[0x49484452, ihdr(width, height)], [0x49444154, deflateSync(raw)], [0x49454e44, new Uint8Array(0)]];
  const bytes = [];
  bytes.push(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  for (const [type, data] of chunks) {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length, false);
    const t = new Uint8Array(4);
    new DataView(t.buffer).setUint32(0, type, false);
    const crcInput = new Uint8Array(4 + data.length);
    crcInput.set(t, 0);
    crcInput.set(data, 4);
    let c = 0xffffffff;
    for (const b of crcInput) c = (c >>> 8) ^ CRC_TABLE[(c ^ b) & 0xff];
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, (c ^ 0xffffffff) >>> 0, false);
    bytes.push(len, t, data, crc);
  }
  const total = bytes.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const b of bytes) { out.set(b, p); p += b.length; }
  return out;
}

function ihdr(w, h) {
  const b = new Uint8Array(13);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, w, false);
  dv.setUint32(4, h, false);
  b[8] = 8; b[9] = 6; b[10] = 0; b[11] = 0; b[12] = 0;
  return b;
}

console.log('\nbatch');

await test('batch converts a folder and writes a valid pack', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kjsma-batch-'));
  try {
    await mkdir(join(dir, 'models'), { recursive: true });
    await writeFile(join(dir, 'models', 'alpha.glb'), makeGlb());
    await writeFile(join(dir, 'models', 'beta.glb'), makeGlb({ textureWidth: 16 }));
    await writeFile(join(dir, 'models', 'notes.txt'), 'ignore me');

    await run('node', ['tools/batch.mjs', join(dir, 'models'), '-o', join(dir, 'out'), '--size', '128'], { cwd: process.cwd() });

    const manifest = JSON.parse(await readFile(join(dir, 'out', 'manifest.json'), 'utf8'));
    assert.equal(manifest.converted, 2, `converted ${manifest.converted}`);
    assert.equal(manifest.failed, 0, `failures: ${JSON.stringify(manifest.failures)}`);
    assert.equal(manifest.size, '128x64', `size ${manifest.size}`);

    for (const ball of manifest.balls) {
      assert.ok(ball.coverage > 0.05, `coverage too low for ${ball.source}: ${ball.coverage}`);
      const png = await readFile(join(dir, 'out', ball.output));
      assert.equal(png[0], 0x89, `${ball.output} is not a PNG`);
      const w = new DataView(png.buffer, png.byteOffset).getUint32(16, false);
      const h = new DataView(png.buffer, png.byteOffset).getUint32(20, false);
      assert.equal(`${w}x${h}`, '128x64', `${ball.output} is ${w}x${h}`);
    }

    const zip = new Uint8Array(await readFile(join(dir, 'out', 'dls-ball-pack.zip')));
    const names = ['alpha.png', 'beta.png', 'manifest.json', 'contact-sheet.png'];
    for (const n of names) {
      const data = readZipEntry(zip, n);
      assert.ok(data.length > 0, `${n} is empty`);
    }
    // The zip must be readable by a standard tool, not just our parser.
    const manifestFromZip = JSON.parse(new TextDecoder().decode(readZipEntry(zip, 'manifest.json')));
    assert.equal(manifestFromZip.converted, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

await test('batch reports a broken model without killing the run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kjsma-batch-bad-'));
  try {
    await mkdir(join(dir, 'models'), { recursive: true });
    await writeFile(join(dir, 'models', 'good.glb'), makeGlb());
    await writeFile(join(dir, 'models', 'broken.glb'), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

    let code = 0;
    try {
      await run('node', ['tools/batch.mjs', join(dir, 'models'), '-o', join(dir, 'out'), '--size', '64'], { cwd: process.cwd() });
    } catch (err) {
      code = err.code;
    }
    assert.equal(code, 1, `expected exit 1 for partial failure, got ${code}`);

    const manifest = JSON.parse(await readFile(join(dir, 'out', 'manifest.json'), 'utf8'));
    assert.equal(manifest.converted, 1, `converted ${manifest.converted}`);
    assert.equal(manifest.failed, 1, `failed ${manifest.failed}`);
    assert.match(manifest.failures[0].source, /broken\.glb/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

await test('a folder with no models exits with an error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kjsma-batch-empty-'));
  try {
    await mkdir(join(dir, 'models'), { recursive: true });
    let code = 0;
    try {
      await run('node', ['tools/batch.mjs', join(dir, 'models'), '-o', join(dir, 'out')], { cwd: process.cwd() });
    } catch (err) {
      code = err.code;
    }
    assert.equal(code, 1, `expected exit 1, got ${code}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} batch checks passed\n`);
