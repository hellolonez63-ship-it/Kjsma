#!/usr/bin/env node
// Experimental writer for ONE examined DLS 19 ball.ftm layout only.
// The format is reverse-engineered and NOT proven compatible with the game.
// Does not modify the OBB or textures. Keep original game files backed up.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';
import { loadModel, readAccessor } from '../lib/glb.js';

if (process.argv.length !== 5) throw new Error('Usage: node tools/dls19_ftm_candidate.mjs <original-ball.ftm> <single-mesh.glb> <candidate.ftm>');
const [templatePath, glbPath, outputPath] = process.argv.slice(2);
if ([templatePath, glbPath].some(path => resolve(path) === resolve(outputPath))) throw new Error('Refusing to overwrite input');
const template = await readFile(templatePath);
const hash = createHash('sha256').update(template).digest('hex');
if (hash !== 'b89841a352bd6f0aacb3d03fb5be86b3f3fd6100b9b33d14fa47b6fccdf47fd4') throw new Error('Unexpected template; this experimental writer only supports the supplied ball.ftm');
const source = await readFile(glbPath);
const model = await loadModel(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
if (model.warnings.length || model.primitives.length !== 1 || model.json.meshes.length !== 1 || model.json.meshes[0].primitives.length !== 1 || model.json.nodes.some(n => n.matrix || n.rotation || n.scale || n.translation)) throw new Error('Unsupported GLB structure');
const p = model.primitives[0];
const primitive = model.json.meshes[0].primitives[0];
if (!p.uvs || primitive.attributes.NORMAL === undefined) throw new Error('Mesh needs normals and UV0');
const normals = readAccessor(model.json, model.buffers, primitive.attributes.NORMAL).data;
const count = p.positions.length / 3;
if (normals.length !== count*3 || p.uvs.length !== count*2 || p.indices.length % 3) throw new Error('Invalid mesh arrays');
for (const data of [p.positions, p.uvs, normals]) for (const x of data) if (!Number.isFinite(x)) throw new Error('Non-finite attribute');
for (const u of p.uvs) if (u < 0 || u > 1) throw new Error('UV outside tested 0..1 range');
for (const i of p.indices) if (i >= count) throw new Error('Index out of bounds');

// Retain source UV seams and prefer UV fidelity when simplifying.
await MeshoptSimplifier.ready;
const [simplified, error] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(p.indices), new Float32Array(p.positions), 3, new Float32Array(p.uvs), 2, [1, 1], null, 1080, 0.05, []);
if (simplified.length !== 1080) throw new Error(`Could not reach 360 triangles without relaxing safeguards (got ${simplified.length / 3})`);
const oldToNew = new Map(), positions = [], uvs = [], norms = [], indices = [];
for (const old of simplified) {
  if (!oldToNew.has(old)) {
    oldToNew.set(old, oldToNew.size);
    positions.push(Array.from(p.positions.slice(old*3, old*3+3)));
    norms.push(Array.from(normals.slice(old*3, old*3+3)));
    uvs.push(Array.from(p.uvs.slice(old*2, old*2+2)));
  }
  indices.push(oldToNew.get(old));
}
if (positions.length > 380) throw new Error(`Simplified mesh exceeds original vertex budget: ${positions.length}`);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const sub = (a,b) => a.map((x,i)=>x-b[i]);
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const unit = a => { const n = Math.hypot(...a); if (n < 1e-12) throw new Error('zero-length normal or tangent'); return a.map(x=>x/n); };
const lo = [0,1,2].map(k => Math.min(...positions.map(v=>v[k])));
const hi = [0,1,2].map(k => Math.max(...positions.map(v=>v[k])));
const center = lo.map((x,k)=>(x+hi[k])/2);
let positive=0, negative=0;
for (let i=0;i<indices.length;i+=3) {
  const [a,b,c] = indices.slice(i,i+3).map(i=>positions[i]);
  const d=dot(cross(sub(b,a),sub(c,a)),sub(a,center));
  if (d > 1e-12) positive++; else if (d < -1e-12) negative++;
}
if (positive+negative < 350 || Math.max(positive,negative)/(positive+negative)<0.95) throw new Error('Unexpected face orientation');
if (negative > positive) for (let i=0;i<indices.length;i+=3) [indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]];
const normalDot = norms.reduce((sum,n,i)=>sum+dot(n,sub(positions[i],center)),0);
if (normalDot < 0) for (let i=0;i<norms.length;i++) norms[i]=norms[i].map(x=>-x);
for (let i=0;i<norms.length;i++) norms[i]=unit(norms[i]);
const radius = Math.max(...positions.flatMap(v=>v.map((x,k)=>Math.abs(x-center[k]))));
if (!(radius > 0)) throw new Error('Degenerate bounds');
const qpositions = positions.map(v=>v.map((x,k)=>(x-center[k])/radius));
// Tangent and bitangent are recalculated on the simplified geometry and UVs.
const tangents=positions.map(()=>[0,0,0]), bitangents=positions.map(()=>[0,0,0]);
for (let i=0;i<indices.length;i+=3) {
  const [a,b,c]=indices.slice(i,i+3), e1=sub(qpositions[b],qpositions[a]), e2=sub(qpositions[c],qpositions[a]);
  const du1=uvs[b][0]-uvs[a][0], dv1=uvs[b][1]-uvs[a][1], du2=uvs[c][0]-uvs[a][0], dv2=uvs[c][1]-uvs[a][1], det=du1*dv2-du2*dv1;
  if (Math.abs(det)<1e-12) continue;
  for (const v of [a,b,c]) for (let k=0;k<3;k++) { tangents[v][k]+=(e1[k]*dv2-e2[k]*dv1)/det; bitangents[v][k]+=(e2[k]*du1-e1[k]*du2)/det; }
}
const snorm = x => Math.round(Math.max(-1,Math.min(1,x))*32767);
const vertexBytes=positions.length*28, indexBytes=indices.length*2;
const oldEnd=0x44+template.readUInt32LE(0x48);
if (oldEnd !== 13156 || template.readUInt32LE(0x70)!==288 || template.readUInt32LE(0x13c)!==28 || template.readUInt16LE(0x152)!==380) throw new Error('Template layout check failed');
const out=Buffer.concat([template.subarray(0,356),Buffer.alloc(vertexBytes+indexBytes),template.subarray(oldEnd)]);
out.writeUInt32LE(288+vertexBytes+indexBytes,0x48);out.writeUInt32LE(vertexBytes,0x74);out.writeUInt32LE(288+vertexBytes,0x78);out.writeUInt32LE(indexBytes,0x7c);
out.writeUInt32LE(indices.length/3,0x148);out.writeUInt16LE(positions.length,0x152);
for (let i=0;i<positions.length;i++) {
  const n=norms[i], t0=tangents[i], proj=dot(n,t0); let t=t0.map((x,k)=>x-n[k]*proj);
  if (Math.hypot(...t)<1e-12) { const ref=Math.abs(n[1])<0.9?[0,1,0]:[1,0,0];t=cross(ref,n); }
  t=unit(t); const w=dot(cross(n,t),bitangents[i])<0?-1:1;
  const values=[...qpositions[i],1,...n,1,...uvs[i],...t,w];
  for (let k=0;k<14;k++) out.writeInt16LE(snorm(values[k]),356+i*28+k*2);
}
const indexStart=356+vertexBytes;
for (let i=0;i<indices.length;i++) out.writeUInt16LE(indices[i],indexStart+i*2);
if (!out.subarray(indexStart+indexBytes).equals(template.subarray(oldEnd))) throw new Error('Trailing template bytes unexpectedly changed');
// Structural readback, not an independent game compatibility test.
if (out.readUInt16LE(0x152)!==positions.length || out.readUInt32LE(0x148)!==360 || out.readUInt32LE(0x48)!==288+vertexBytes+indexBytes) throw new Error('Header readback failed');
for (let i=0;i<indices.length;i++) if (out.readUInt16LE(indexStart+i*2)!==indices[i]) throw new Error('Index readback failed');
await writeFile(outputPath,out,{flag:'wx'});
console.log(JSON.stringify({vertices:positions.length,triangles:indices.length/3,simplificationError:error,sourceVertices:count,sourceTriangles:p.indices.length/3,bytes:out.length,sha256:createHash('sha256').update(out).digest('hex'),warning:'Candidate FTTM only; UV convention, template metadata and runtime compatibility remain unverified.'},null,2));
