#!/usr/bin/env node
// Build genuine mesh + matching base-colour texture pairs for AssetStudio Mobile.
// Restricted deliberately to simple, untransformed, single-primitive models.
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { loadModel, imageBytes, readAccessor } from '../lib/glb.js';

const source = process.argv[2] || 'google_drive';
const output = process.argv[3] || 'juggle-ball-pack';
await mkdir(output, { recursive: true });
const results = [];
for (const file of (await readdir(source)).filter(f => f.toLowerCase().endsWith('.glb')).sort()) {
  const data = await readFile(join(source, file));
  const model = await loadModel(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  const j = model.json;
  if (model.warnings.length || model.primitives.length !== 1 || j.meshes.length !== 1 || j.meshes[0].primitives.length !== 1 || j.nodes.some(n => n.matrix || n.rotation || n.scale || n.translation)) throw new Error(`${file}: unsupported model structure`);
  const original = j.meshes[0].primitives[0], p = model.primitives[0];
  if (original.attributes.NORMAL === undefined || !p.uvs || original.attributes.TEXCOORD_0 === undefined) throw new Error(`${file}: missing normal or UV0`);
  const material = model.materials[p.material];
  if (!material || material.texCoord !== 0 || material.transform || material.baseColorFactor.some(v => v !== 1)) throw new Error(`${file}: unsupported material`);
  const tex = model.textures[material.textureIndex];
  const image = imageBytes(model, tex?.imageIndex);
  if (!image || model.images[tex.imageIndex].mimeType !== 'image/png') throw new Error(`${file}: missing base-color PNG`);
  const normals = readAccessor(j, model.buffers, original.attributes.NORMAL).data;
  const count = p.positions.length / 3;
  if (normals.length !== count * 3 || p.uvs.length !== count * 2) throw new Error(`${file}: attribute length mismatch`);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.positions.length; i++) { let k = i % 3; lo[k] = Math.min(lo[k], p.positions[i]); hi[k] = Math.max(hi[k], p.positions[i]); }
  const center = lo.map((n, i) => (n + hi[i]) / 2);
  const scale = 1 / Math.max(...hi.map((n, i) => n - lo[i]));
  if (!Number.isFinite(scale)) throw new Error(`${file}: invalid bounds`);
  // Most inputs have their surface wound inward. Compare face direction with
  // the ball centre, and fix winding/normals before the coordinate conversion.
  let outward = 0, inward = 0;
  for (let i = 0; i < p.indices.length; i += 3) {
    const [a,b,c] = [p.indices[i],p.indices[i+1],p.indices[i+2]].map(idx => [0,1,2].map(k => p.positions[idx*3+k] - center[k]));
    const u = b.map((x,k) => x-a[k]), v = c.map((x,k) => x-a[k]);
    const cross = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
    const d = cross.reduce((sum,x,k) => sum+x*a[k],0);
    if (d > 1e-12) outward++; else if (d < -1e-12) inward++;
  }
  if (Math.max(inward, outward) < (inward + outward) * 0.95 || inward + outward === 0) throw new Error(`${file}: inconsistent face orientation`);
  const insideOut = inward > outward;
  // glTF is right-handed, while the target OBJ is direct Unity coordinates.
  // Reflect Z and reverse winding; PNG top-left UVs -> Unity/OBJ bottom-left.
  const fmt = v => { if (!Number.isFinite(v)) throw new Error(`${file}: non-finite attribute`); return (Math.abs(v) < 0.0000005 ? 0 : v).toFixed(6); };
  const lines = ['# GLB mesh scaled to UVBall bounding-box size', 'o UVBall'];
  for (let i = 0; i < count; i++) lines.push(`v ${fmt((p.positions[i*3]-center[0])*scale)} ${fmt((p.positions[i*3+1]-center[1])*scale)} ${fmt(-(p.positions[i*3+2]-center[2])*scale)}`);
  for (let i = 0; i < count; i++) lines.push(`vt ${fmt(p.uvs[i*2])} ${fmt(1-p.uvs[i*2+1])}`);
  const normalSign = insideOut ? -1 : 1;
  for (let i = 0; i < count; i++) lines.push(`vn ${fmt(normalSign*normals[i*3])} ${fmt(normalSign*normals[i*3+1])} ${fmt(-normalSign*normals[i*3+2])}`);
  lines.push('g submesh_0');
  for (let i = 0; i < p.indices.length; i += 3) {
    const ids = (insideOut ? [p.indices[i], p.indices[i+1], p.indices[i+2]] : [p.indices[i], p.indices[i+2], p.indices[i+1]]).map(idx => { if (idx >= count) throw new Error(`${file}: invalid index`); return idx + 1; });
    lines.push(`f ${ids.map(id => `${id}/${id}/${id}`).join(' ')}`);
  }
  const name = basename(file, '.glb'), dir = join(output, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'UVBall.obj'), lines.join('\n') + '\n');
  await writeFile(join(dir, 'ball.png'), image);
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  results.push({ name, vertices: count, triangles: p.indices.length / 3, png: `${view.getUint32(16)}x${view.getUint32(20)}` });
  console.log(name, count, p.indices.length/3, results.at(-1).png);
}
if (!results.length) throw new Error('No GLB models found');
await writeFile(join(output, 'manifest.json'), JSON.stringify(results, null, 2) + '\n');
