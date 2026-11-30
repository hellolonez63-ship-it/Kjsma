// Builds a textured UV-sphere GLB used by the tests and the docs screenshots.
import { encodePNG } from '../lib/bake.js';

function checkerTexture(w, h, markerUV = null) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const cx = Math.floor((x / w) * 8);
      const cy = Math.floor((y / h) * 4);
      const on = (cx + cy) % 2 === 0;
      data[i] = on ? 230 : 30;
      data[i + 1] = on ? 40 : 60;
      data[i + 2] = on ? 40 : 210;
      data[i + 3] = 255;
      if (markerUV) {
        // A single unambiguous yellow dot: the only texel with high red AND green.
        const du = (x + 0.5) / w - markerUV[0];
        const dv = (y + 0.5) / h - markerUV[1];
        if (Math.hypot(du, dv) < 0.015) {
          data[i] = 255; data[i + 1] = 255; data[i + 2] = 0;
        }
      }
    }
  }
  return { data, width: w, height: h, markerUV };
}

export function sphereMesh(segments = 48, rings = 32, distort = false) {
  const verts = [];
  const uvs = [];
  const indices = [];

  for (let y = 0; y <= rings; y++) {
    const v = y / rings;
    const theta = v * Math.PI;
    for (let x = 0; x <= segments; x++) {
      const u = x / segments;
      const phi = u * Math.PI * 2;
      const px = Math.sin(theta) * Math.cos(phi);
      const py = Math.cos(theta);
      const pz = Math.sin(theta) * Math.sin(phi);
      verts.push(px * 0.11, py * 0.11, pz * 0.11); // real-world ball radius: 11 cm
      // When distort is set, the UV atlas is deliberately warped (u^2). A x
      // correct spherical reprojection must undo this and match the clean bake.
      uvs.push(distort ? u * u : u, v);
    }
  }

  const row = segments + 1;
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segments; x++) {
      const a = y * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { verts, uvs, indices };
}

function pad4(n) { return (n + 3) & ~3; }

export function buildFixtureGLB({ size = 256, distort = false, markerUV = null } = {}) {
  const { verts, uvs, indices } = sphereMesh(48, 32, distort);
  const tex = checkerTexture(size, size / 2, markerUV);
  const png = encodePNG(tex.data, tex.width, tex.height);

  const positions = Float32Array.from(verts);
  const texcoords = Float32Array.from(uvs);
  const idx = Uint32Array.from(indices);

  const chunks = [
    { data: new Uint8Array(positions.buffer), target: 34962 },
    { data: new Uint8Array(texcoords.buffer), target: 34962 },
    { data: new Uint8Array(idx.buffer), target: 34963 },
  ];

  let offset = 0;
  const views = [];
  const blobs = [];
  for (const c of chunks) {
    views.push({ buffer: 0, byteOffset: offset, byteLength: c.data.length, target: c.target });
    blobs.push(c.data);
    offset += pad4(c.data.length);
    // alignment padding
    blobs.push(new Uint8Array(pad4(c.data.length) - c.data.length));
  }
  const pngViewIndex = views.length;
  views.push({ buffer: 0, byteOffset: offset, byteLength: png.length });
  blobs.push(png);
  offset += pad4(png.length);

  const bin = new Uint8Array(offset);
  let p = 0;
  for (const b of blobs) { bin.set(b, p); p += b.length; }

  const json = {
    asset: { version: '2.0', generator: 'kjsma test fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Ball', mesh: 0, translation: [0, 0, 0] }],
    meshes: [{
      name: 'BallMesh',
      primitives: [{
        attributes: { POSITION: 0, TEXCOORD_0: 1 },
        indices: 2,
        material: 0,
        mode: 4,
      }],
    }],
    materials: [{
      name: 'BallSkin',
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 0.5,
      },
    }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ wrapS: 10497, wrapT: 10497 }],
    images: [{ bufferView: pngViewIndex, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [-0.11, -0.11, -0.11], max: [0.11, 0.11, 0.11] },
      { bufferView: 1, componentType: 5126, count: texcoords.length / 2, type: 'VEC2' },
      { bufferView: 2, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad4(jsonBytes.length);
  const jsonChunk = new Uint8Array(jsonPad).fill(0x20);
  jsonChunk.set(jsonBytes);

  const binPad = pad4(bin.length);
  const binChunk = new Uint8Array(binPad);
  binChunk.set(bin);

  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const glb = new Uint8Array(total);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonChunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonChunk, 20);
  const binHeader = 20 + jsonChunk.length;
  dv.setUint32(binHeader, binChunk.length, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  glb.set(binChunk, binHeader + 8);
  return glb;
}
