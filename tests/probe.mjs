import assert from 'node:assert/strict';
import { findIndexBuffers, probeFloatsBefore, findMagics, probeMesh, validateMeshTopology } from '../lib/probe.js';
import { encodePNG } from '../lib/bake.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
};

/** Build a plausible interleaved ball mesh: 24-byte stride, then u16 indices. */
function syntheticMesh({ vertices = 872, triangles = 1404, stride = 24, prefix = 4096 } = {}) {
  const total = prefix + vertices * stride + triangles * 3 * 2 + 2048;
  const bytes = new Uint8Array(total);
  // Deterministic pseudo-random fill so nothing accidentally looks like structure.
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(rnd() * 256);

  const vertStart = prefix;
  const view = new DataView(bytes.buffer);
  const R = 0.112;
  for (let v = 0; v < vertices; v++) {
    const theta = (v / vertices) * Math.PI;
    const phi = v * 2.399963; // golden angle-ish
    view.setFloat32(vertStart + v * stride, Math.sin(theta) * Math.cos(phi) * R, true);
    view.setFloat32(vertStart + v * stride + 4, Math.cos(theta) * R, true);
    view.setFloat32(vertStart + v * stride + 8, Math.sin(theta) * Math.sin(phi) * R, true);
  }

  const idxStart = vertStart + vertices * stride;
  const iv = new DataView(bytes.buffer);
  for (let t = 0; t < triangles * 3; t++) {
    iv.setUint16(idxStart + t * 2, (t * 7) % vertices, true);
  }
  return { bytes, idxStart, vertStart, vertices, triangles };
}

console.log('\nprobe');

test('finds a synthetic index buffer at the right offset', () => {
  const { bytes, idxStart } = syntheticMesh();
  const found = findIndexBuffers(bytes);
  assert.ok(found.length > 0, 'no index buffers found');
  const exact = found.find((f) => f.offset === idxStart);
  assert.ok(exact, `expected offset ${idxStart}, got ${found.map((f) => f.offset).join(',')}`);
  assert.ok(exact.triangles > 400, `only ${exact.triangles} triangles`);
});

test('recovers the matching vertex buffer and stride', () => {
  const { bytes, idxStart, vertStart, vertices } = syntheticMesh();
  const candidates = probeFloatsBefore(bytes, idxStart, vertices);
  assert.ok(candidates.length > 0, 'no vertex candidates');
  const best = candidates[0];
  assert.equal(best.stride, 24, `stride ${best.stride}`);
  assert.equal(best.startByte, vertStart, `start ${best.startByte} vs ${vertStart}`);
});

test('does not report geometry in a texture-only container', () => {
  // A realistic worst case: big PNG textures back to back, then random padding.
  const parts = [];
  for (let i = 0; i < 12; i++) {
    const w = 64, h = 64;
    const data = new Uint8ClampedArray(w * h * 4);
    let seed = 999 + i;
    for (let p = 0; p < data.length; p++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[p] = seed & 0xff;
    }
    parts.push(encodePNG(data, w, h));
  }
  const noise = new Uint8Array(300000);
  let seed = 424242;
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    noise[i] = seed & 0xff;
  }
  const total = parts.reduce((s, p) => s + p.length, 0) + noise.length;
  const container = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { container.set(p, off); off += p.length; }
  container.set(noise, off);

  const result = probeMesh(container);
  assert.equal(result.meshesWithVertexData, 0,
    `false positive: ${result.meshesWithVertexData} meshes claimed in texture-only data`);
  assert.notEqual(result.verdict.level, 'good');
});

test('rejects a run of a single repeated value', () => {
  // Zero padding is u16 0 forever: it must not be mistaken for indices.
  const bytes = new Uint8Array(8192);
  const found = findIndexBuffers(bytes);
  assert.equal(found.length, 0, `reported ${found.length} index buffers in zero padding`);
});

test('detects FMDL magic and upgrades the verdict', () => {
  const { bytes } = syntheticMesh();
  bytes.set([0x46, 0x4d, 0x44, 0x4c], 128); // "FMDL"
  const magics = findMagics(bytes);
  assert.ok(magics.some((m) => m.label.startsWith('FMDL')));
  const result = probeMesh(bytes);
  assert.equal(result.verdict.level, 'good');
});

test('verdict is "none" for a pure-noise container', () => {
  const bytes = new Uint8Array(200000);
  let seed = 7;
  for (let i = 0; i < bytes.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    bytes[i] = seed & 0xff;
  }
  const result = probeMesh(bytes);
  assert.equal(result.verdict.level, 'none', `got ${result.verdict.level}: ${result.verdict.text}`);
});

test('topology check accepts a closed mesh and rejects noise', () => {
  // Real closed surface: a fan-wrapped sphere where every interior edge is shared.
  const nv = 24, rings = 8, seg = 8;
  const idx = [];
  const row = seg + 1;
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < seg; x++) {
      const a = y * row + x, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const bytes = new Uint8Array(nv * 12 + idx.length * 2 + 64);
  const dv = new DataView(bytes.buffer);
  const idxStart = 64;
  idx.forEach((v, i) => dv.setUint16(idxStart + i * 2, v, true));
  const good = { offset: idxStart, indices: idx.length, vertexCount: (rings + 1) * row };
  assert.equal(validateMeshTopology(bytes, good), true, 'closed mesh wrongly rejected');

  const noise = new Uint8Array(idx.length * 2 + 64);
  let seed = 31;
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    noise[i] = seed & 0xff;
  }
  const bad = { offset: 0, indices: idx.length, vertexCount: 60 };
  assert.equal(validateMeshTopology(noise, bad), false, 'noise wrongly accepted');
});

console.log(`\n${passed} probe checks passed\n`);
