/**
 * Re-projects a textured 3D ball model into a flat 2D image.
 *
 * DLS 19 balls are not interchangeable meshes — the game keeps its own sphere and
 * swaps only the texture. So "convert a GLB to a DLS ball" really means
 * "unwrap this GLB's surface into the image the game wraps around its sphere".
 *
 * Pure maths + typed arrays: no canvas, no GL, so it is testable under Node.
 */

export const PROJECTIONS = {
  // Full equirectangular map, 2:1. Most texels per unit of ball surface.
  equirect: { label: 'Equirectangular 2:1', aspect: 0.5, wrapU: true },
  // Equirectangular squeezed into a square, for slots that expect 1:1 images.
  squareSphere: { label: 'Square sphere unwrap 1:1', aspect: 1, wrapU: true },
  // Reproduce the model's own UV layout untouched (1:1 atlas).
  uvAtlas: { label: 'Original UV atlas 1:1', aspect: 1, wrapU: false },
};

const TWO_PI = Math.PI * 2;

/* ------------------------------------------------------------ projections */
function makeProjector(kind) {
  switch (kind) {
    case 'uvAtlas':
      return (nx, ny, nz, u, v, out) => {
        out[0] = u;
        out[1] = v;
        return true;
      };
    case 'squareSphere':
      // Lambert cylindrical equal-area squeezed into a square: no pole pinch,
      // which suits balls whose graphics sit near the poles.
      return (nx, ny, nz, u, v, out) => {
        out[0] = 0.5 + Math.atan2(nz, nx) / TWO_PI;
        out[1] = 0.5 - Math.asin(clamp(ny, -1, 1)) / Math.PI;
        return true;
      };
    case 'equirect':
    default:
      return (nx, ny, nz, u, v, out) => {
        out[0] = 0.5 + Math.atan2(nz, nx) / TWO_PI;
        out[1] = Math.acos(clamp(ny, -1, 1)) / Math.PI;
        return true;
      };
  }
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ---------------------------------------------------------------- sampling */
function makeSampler(tex) {
  const { data, width, height, wrapS = 10497, wrapT = 10497 } = tex;

  const wrapIndex = (val, size, mode) => {
    if (mode === 33071) return clamp(val, 0, size - 1);          // CLAMP_TO_EDGE
    if (mode === 33648) {                                        // MIRRORED_REPEAT
      const m = ((val % (2 * size)) + 2 * size) % (2 * size);
      return m >= size ? 2 * size - 1 - m : m;
    }
    return ((val % size) + size) % size;                         // REPEAT
  };

  return (u, v, out) => {
    const x = u * width - 0.5;
    const y = v * height - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;

    const xa = wrapIndex(x0, width, wrapS);
    const xb = wrapIndex(x0 + 1, width, wrapS);
    const ya = wrapIndex(y0, height, wrapT);
    const yb = wrapIndex(y0 + 1, height, wrapT);

    const i00 = (ya * width + xa) * 4;
    const i10 = (ya * width + xb) * 4;
    const i01 = (yb * width + xa) * 4;
    const i11 = (yb * width + xb) * 4;

    for (let c = 0; c < 4; c++) {
      const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * fx;
      const bot = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * fx;
      out[c] = top + (bot - top) * fy;
    }
  };
}

/* -------------------------------------------------------------------- bake */
/**
 * @param {object} opts
 * @param {Array}  opts.primitives   from loadModel()
 * @param {Array}  opts.materials    from loadModel()
 * @param {Map}    opts.textures     materialIndex -> RGBA texture
 * @param {number} opts.width
 * @param {number} opts.height
 * @param {string} opts.projection
 * @param {number} opts.supersample  1..4 (renders N x N per output pixel)
 * @param {number} opts.fillHoles    dilation passes over unwritten texels
 * @param {number} opts.opaque       force alpha to 255
 * @returns {{data:Uint8ClampedArray,width:number,height:number,coverage:number}}
 */
export function bake(opts) {
  const {
    primitives,
    materials = [],
    textures = new Map(),
    width = 1024,
    height = 512,
    projection = 'equirect',
    supersample = 2,
    fillHoles = 12,
    opaque = false,
  } = opts;

  const projDef = PROJECTIONS[projection] || PROJECTIONS.equirect;
  const project = makeProjector(projDef.wrapU || projection === 'uvAtlas' ? projection : 'equirect');

  const scale = Math.max(1, Math.min(4, Math.round(supersample)));
  const W = width * scale;
  const H = height * scale;

  // Premultiplied-style accumulation so transparent texture texels do not bleed black.
  const accR = new Float32Array(W * H);
  const accG = new Float32Array(W * H);
  const accB = new Float32Array(W * H);
  const accA = new Float32Array(W * H);
  const weight = new Float32Array(W * H);

  const samplers = new Map();
  const colourOf = (materialIndex) => {
    const m = materials[materialIndex];
    return m ? m.baseColorFactor : [0.82, 0.82, 0.82, 1];
  };

  const { center, radius } = modelBounds(primitives);

  const p = new Float32Array(2);
  const sampled = new Float32Array(4);
  const tri = [
    { x: 0, y: 0, u: 0, v: 0 },
    { x: 0, y: 0, u: 0, v: 0 },
    { x: 0, y: 0, u: 0, v: 0 },
  ];

  const drawTriangle = (a, b, c, sourceU, sourceV, matIndex) => {
    const tex = textures.get(matIndex) || null;
    const sampler = tex ? (samplers.get(matIndex) || samplers.set(matIndex, makeSampler(tex)).get(matIndex)) : null;
    const col = colourOf(matIndex);

    // Rasterise in supersampled target space.
    const ax = a.x * W, ay = a.y * H;
    const bx = b.x * W, by = b.y * H;
    const cx = c.x * W, cy = c.y * H;

    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minX > maxX || minY > maxY) return;

    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) return;

    // Source UVs are interpolated with the same barycentrics, so textures from the
    // original atlas are reproduced exactly rather than through a UV-less average.
    const ua = sourceU ? a.u : 0, va = sourceV ? a.v : 0;
    const ub = sourceU ? b.u : 0, vb = sourceV ? b.v : 0;
    const uc = sourceU ? c.u : 0, vc = sourceV ? c.v : 0;

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;

        let r, g, bl, al;
        if (sampler) {
          const u = w0 * ua + w1 * ub + w2 * uc;
          const v = w0 * va + w1 * vb + w2 * vc;
          sampler(u, v, sampled);
          r = sampled[0]; g = sampled[1]; bl = sampled[2]; al = sampled[3];
        } else {
          r = col[0] * 255; g = col[1] * 255; bl = col[2] * 255; al = col[3] * 255;
        }

        const i = y * W + x;
        const wgt = al > 0 ? al / 255 : 1e-4;
        accR[i] += r * wgt;
        accG[i] += g * wgt;
        accB[i] += bl * wgt;
        accA[i] += al;
        weight[i] += wgt;
      }
    }
  };

  for (const prim of primitives) {
    const { positions, uvs, indices } = prim;
    const hasUV = !!uvs;
    const stride = indices.length;

    for (let t = 0; t + 2 < stride; t += 3) {
      const ids = [indices[t], indices[t + 1], indices[t + 2]];

      for (let k = 0; k < 3; k++) {
        const vi = ids[k];
        const dx = positions[vi * 3] - center[0];
        const dy = positions[vi * 3 + 1] - center[1];
        const dz = positions[vi * 3 + 2] - center[2];
        const len = Math.hypot(dx, dy, dz) || 1;
        const nx = dx / len, ny = dy / len, nz = dz / len;
        const su = hasUV ? uvs[vi * 2] : 0;
        const sv = hasUV ? uvs[vi * 2 + 1] : 0;

        if (!project(nx, ny, nz, su, sv, p)) { tri[k].x = NaN; break; }
        tri[k].x = p[0];
        tri[k].y = p[1];
        tri[k].u = su;
        tri[k].v = sv;
      }
      if (Number.isNaN(tri[0].x)) continue;

      // Unwrap the seam: pull vertices onto a common side of the map at u +/- 1,
      // then draw the same triangle at three offsets so both edges of the image
      // are filled and no seam line is left behind.
      const base = tri[0].x;
      for (let k = 1; k < 3; k++) {
        while (tri[k].x - base > 0.5) tri[k].x -= 1;
        while (tri[k].x - base < -0.5) tri[k].x += 1;
      }

      const offsets = projDef.wrapU ? [-1, 0, 1] : [0];
      for (const off of offsets) {
        const A = { x: tri[0].x + off, y: tri[0].y, u: tri[0].u, v: tri[0].v };
        const B = { x: tri[1].x + off, y: tri[1].y, u: tri[1].u, v: tri[1].v };
        const C = { x: tri[2].x + off, y: tri[2].y, u: tri[2].u, v: tri[2].v };
        if (Math.max(A.x, B.x, C.x) < 0 || Math.min(A.x, B.x, C.x) > 1) continue;
        drawTriangle(A, B, C, hasUV, hasUV, prim.material);
      }
    }
  }

  // Resolve accumulation into RGBA.
  const data = new Uint8ClampedArray(W * H * 4);
  const covered = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (weight[i] > 0) {
      data[i * 4] = accR[i] / weight[i];
      data[i * 4 + 1] = accG[i] / weight[i];
      data[i * 4 + 2] = accB[i] / weight[i];
      const a = accA[i] / Math.max(weight[i], 1e-6);
      data[i * 4 + 3] = opaque ? 255 : a;
      covered[i] = 1;
    }
  }

  const coverage = covered.reduce((s, v) => s + v, 0) / (W * H);
  if (fillHoles > 0) fill(covered, data, W, H, fillHoles, opaque);

  // Downsample supersampled buffer.
  if (scale === 1) return { data, width: W, height: H, coverage, scale };
  return { data: downsample(data, W, H, scale), width, height, coverage, scale };
}

/* --------------------------------------------------------------- utilities */
export function modelBounds(primitives) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of primitives) {
    const a = p.positions;
    for (let i = 0; i < a.length; i += 3) {
      if (a[i] < minX) minX = a[i];
      if (a[i] > maxX) maxX = a[i];
      if (a[i + 1] < minY) minY = a[i + 1];
      if (a[i + 1] > maxY) maxY = a[i + 1];
      if (a[i + 2] < minZ) minZ = a[i + 2];
      if (a[i + 2] > maxZ) maxZ = a[i + 2];
    }
  }
  if (!Number.isFinite(minX)) return { center: [0, 0, 0], radius: 1 };
  return {
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    radius: Math.max(maxX - minX, maxY - minY, maxZ - minZ) / 2 || 1,
  };
}

/** Grow covered texels outward so mipmapping does not bleed black into the ball. */
export function fill(covered, data, W, H, passes, opaque) {
  let frontier = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) if (covered[y * W + x]) frontier.push(y * W + x);
  }
  let next = [];
  for (let pass = 0; pass < passes && frontier.length; pass++) {
    next = [];
    for (const idx of frontier) {
      const x = idx % W;
      const y = (idx - x) / W;
      const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      for (const [nx, ny] of neighbours) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (covered[ni]) continue; // also de-dupes within this pass
        covered[ni] = 1;
        data[ni * 4] = data[idx * 4];
        data[ni * 4 + 1] = data[idx * 4 + 1];
        data[ni * 4 + 2] = data[idx * 4 + 2];
        data[ni * 4 + 3] = opaque ? 255 : data[idx * 4 + 3];
        next.push(ni);
      }
    }
    frontier = next;
  }
}

function downsample(data, W, H, scale) {
  const w = W / scale;
  const h = H / scale;
  const out = new Uint8ClampedArray(w * h * 4);
  const n = scale * scale;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const i = ((y * scale + sy) * W + (x * scale + sx)) * 4;
          // alpha-weighted to avoid dark fringes on transparent edges
          const w0 = data[i + 3] / 255;
          r += data[i] * w0; g += data[i + 1] * w0; b += data[i + 2] * w0;
          a += data[i + 3];
        }
      }
      const o = (y * w + x) * 4;
      const aw = a / n || 1;
      out[o] = r / (aw * n / 255) || 0;
      out[o + 1] = g / (aw * n / 255) || 0;
      out[o + 2] = b / (aw * n / 255) || 0;
      out[o + 3] = a / n;
    }
  }
  return out;
}

/* -------------------------------------------------------------- PNG output */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Minimal stored-block zlib stream (no compression library required). */
function zlibStored(bytes) {
  const blocks = Math.ceil(bytes.length / 65535) || 1;
  const out = new Uint8Array(2 + blocks * 5 + bytes.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let i = 0; i < blocks; i++) {
    const start = i * 65535;
    const len = Math.min(65535, bytes.length - start);
    out[o++] = i === blocks - 1 ? 1 : 0;
    out[o++] = len & 0xff;
    out[o++] = (len >> 8) & 0xff;
    out[o++] = ~len & 0xff;
    out[o++] = (~len >> 8) & 0xff;
    out.set(bytes.subarray(start, start + len), o);
    o += len;
  }
  const ad = adler32(bytes);
  out[o++] = (ad >>> 24) & 0xff;
  out[o++] = (ad >>> 16) & 0xff;
  out[o++] = (ad >>> 8) & 0xff;
  out[o++] = ad & 0xff;
  return out.subarray(0, o);
}

/** Encode RGBA pixels as an 8-bit RGBA PNG. */
export function encodePNG(data, width, height) {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    raw.set(data.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  }

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 6;    // colour type RGBA
  ihdr[10] = 0;   // deflate
  ihdr[11] = 0;   // adaptive filtering
  ihdr[12] = 0;   // no interlace

  const chunk = (type, payload) => {
    const out = new Uint8Array(12 + payload.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, payload.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    const crcBuf = out.subarray(4, 8 + payload.length);
    v.setUint32(8 + payload.length, crc32(crcBuf));
    return out;
  };

  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { png.set(p, off); off += p.length; }
  return png;
}
