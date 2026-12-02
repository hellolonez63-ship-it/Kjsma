#!/usr/bin/env python3
"""Experimental single-ball bundle rebuild. Requires UnityPy and Pillow.

Usage: python tools/juggle_unity6_test.py data.unity3d UVBall.obj ball.png output.unity3d [--lite]
Specifically guarded for the supplied original bundle, not arbitrary Unity games.
"""
import hashlib, math, struct, sys
from pathlib import Path
import UnityPy
from PIL import Image, ImageChops, ImageStat
from UnityPy.helpers.MeshHelper import MeshHandler
from UnityPy.streams import EndianBinaryReader

EXPECTED_SHA256 = '26d745ba041647af1cddf34c99a65337201cdec8a70be12cd6348eb508cd888f'
if len(sys.argv) not in (5, 6) or (len(sys.argv) == 6 and sys.argv[5] != '--lite'):
    raise SystemExit(__doc__)
lite = len(sys.argv) == 6
source, obj_path, png_path, out_path = map(Path, sys.argv[1:5])
if source.resolve() == out_path.resolve():
    raise SystemExit('Refusing to overwrite input')
if hashlib.sha256(source.read_bytes()).hexdigest() != EXPECTED_SHA256:
    raise SystemExit('Unexpected input bundle; refusing to patch it')

verts, normals, uvs, faces = [], [], [], []
for line in obj_path.read_text(encoding='utf-8').splitlines():
    row = line.split()
    if not row: continue
    if row[0] == 'v': verts.append(tuple(map(float,row[1:4])))
    if row[0] == 'vn': normals.append(tuple(map(float,row[1:4])))
    if row[0] == 'vt': uvs.append(tuple(map(float,row[1:3])))
    if row[0] == 'f':
        if len(row) != 4: raise ValueError('Only triangular faces supported')
        face = []
        for x in row[1:]:
            v,t,n = map(int,x.split('/'))
            if v != t or v != n: raise ValueError('Expected aligned vertex/uv/normal indices')
            face.append(v-1)
        faces.append(face)
N = len(verts)
if not 0 < N <= 65535 or len(normals)!=N or len(uvs)!=N or not faces:
    raise ValueError('OBJ arrays invalid or exceed 16-bit index range')
if any(i < 0 or i >= N for f in faces for i in f): raise ValueError('Index out of range')
if any(not math.isfinite(x) for seq in (verts,normals,uvs) for row in seq for x in row): raise ValueError('Non-finite attribute')

# Generate tangents and handedness for the target material's normal-map channel.
tan = [[0.,0.,0.] for _ in verts]
bitan = [[0.,0.,0.] for _ in verts]
for a,b,c in faces:
    e1 = [verts[b][k]-verts[a][k] for k in range(3)]
    e2 = [verts[c][k]-verts[a][k] for k in range(3)]
    du1,dv1 = [uvs[b][k]-uvs[a][k] for k in range(2)]
    du2,dv2 = [uvs[c][k]-uvs[a][k] for k in range(2)]
    det = du1*dv2-du2*dv1
    if abs(det) < 1e-12: continue
    s = [(e1[k]*dv2-e2[k]*dv1)/det for k in range(3)]
    t = [(e2[k]*du1-e1[k]*du2)/det for k in range(3)]
    for i in (a,b,c):
        for k in range(3): tan[i][k]+=s[k]; bitan[i][k]+=t[k]
def unit(v):
    length=math.sqrt(sum(x*x for x in v))
    return [x/length for x in v] if length>1e-12 else [0.,0.,0.]
tangents=[]
for i in range(N):
    n=unit(normals[i]); t=tan[i]; dot=sum(n[k]*t[k] for k in range(3))
    t=unit([t[k]-n[k]*dot for k in range(3)])
    if sum(x*x for x in t)<0.5:
        ref=[0.,1.,0.] if abs(n[1])<0.9 else [1.,0.,0.]
        t=unit([ref[1]*n[2]-ref[2]*n[1],ref[2]*n[0]-ref[0]*n[2],ref[0]*n[1]-ref[1]*n[0]])
    cross=[n[1]*t[2]-n[2]*t[1],n[2]*t[0]-n[0]*t[2],n[0]*t[1]-n[1]*t[0]]
    w=-1.0 if sum(cross[k]*bitan[i][k] for k in range(3))<0 else 1.0
    tangents.append((*t,w))

E=UnityPy.load(str(source))
bundle=next(iter(E.files.values()))
resource=bundle.files['resources.assets']
mesh_obj=resource.objects[1017]
tex_obj=resource.objects[630]
if mesh_obj.type.name!='Mesh' or tex_obj.type.name!='Texture2D': raise ValueError('Unexpected resource IDs')
tree=mesh_obj.read_typetree()
if tree['m_Name']!='UVBall' or tex_obj.read().m_Name!='WorldCup2022': raise ValueError('Unexpected target names')
if len(tree['m_SubMeshes'])!=1 or tree['m_MeshLodInfo']['m_NumLevels']!=1: raise ValueError('Unexpected mesh structure')
lo=[min(v[k] for v in verts) for k in range(3)]
hi=[max(v[k] for v in verts) for k in range(3)]
box={'m_Center':dict(zip('xyz',[(lo[k]+hi[k])/2 for k in range(3)])),
     'm_Extent':dict(zip('xyz',[(hi[k]-lo[k])/2 for k in range(3)]))}
sub=tree['m_SubMeshes'][0]
sub.update(firstByte=0,indexCount=len(faces)*3,topology=0,baseVertex=0,firstVertex=0,vertexCount=N,localAABB=box)
tree['m_LocalAABB']=box
tree['m_IndexFormat']=0
tree['m_IndexBuffer']=struct.pack('<'+'H'*(len(faces)*3),*(i for f in faces for i in f))
channels=[dict(stream=0,offset=0,format=0,dimension=0) for _ in range(14)]
for idx,offset,dim in ((0,0,3),(1,12,3),(2,24,4),(4,40,2)):
    channels[idx]=dict(stream=0,offset=offset,format=0,dimension=dim)
blob=bytearray()
for v,n,t,uv in zip(verts,normals,tangents,uvs): blob.extend(struct.pack('<12f',*v,*n,*t,*uv))
tree['m_VertexData']={'m_VertexCount':N,'m_Channels':channels,'m_DataSize':bytes(blob)}
tree['m_StreamData']={'offset':0,'size':0,'path':''}
mesh_obj.save_typetree(tree)
texture=tex_obj.read()
with Image.open(png_path) as img:
    source_image = img.convert('RGBA')
if lite:
    # Original slot uses ETC1 RGB (crunched); input here must be opaque.
    if source_image.getchannel('A').getextrema() != (255, 255):
        raise ValueError('Lite mode requires an opaque source image')
    source_image = source_image.resize((512, 512), Image.Resampling.LANCZOS)
    texture.set_image(source_image, target_format=34, mipmap_count=8)
else:
    texture.set_image(source_image, target_format=4, mipmap_count=1)
texture.save()
# UnityPy otherwise reserializes every SerializedFile in the archive, even
# untouched levels. Preserve all non-target entries byte-for-byte instead.
for name, item in list(bundle.files.items()):
    if name != 'resources.assets' and not isinstance(item, EndianBinaryReader):
        raw = EndianBinaryReader(item.reader.bytes)
        raw.flags = item.flags
        bundle.files[name] = raw
out_path.write_bytes(bundle.save(packer='original'))
print('Wrote',out_path,'bytes',out_path.stat().st_size)
# Reload independently and verify data, the LOD field and the image survived serialization.
check=UnityPy.load(str(out_path)); b2=next(iter(check.files.values())); r2=b2.files['resources.assets']
m2=r2.objects[1017]; mt=m2.read_typetree(); h=MeshHandler(m2.read()); h.process()
assert mt['m_MeshLodInfo']==tree['m_MeshLodInfo']
assert h.m_VertexCount==N and len(h.m_Vertices)==N and len(h.m_UV0)==N
assert len(h.m_IndexBuffer)==len(faces)*3
assert mt['m_StreamData']['path']=='' and mt['m_SubMeshes'][0]['indexCount']==len(faces)*3
tex2=r2.objects[630].read()
decoded=tex2.image.convert('RGBA')
assert decoded.size == source_image.size
if lite:
    assert tex2.m_TextureFormat == 34 and tex2.m_MipCount == 8
    error = ImageStat.Stat(ImageChops.difference(decoded.convert('RGB'), source_image.convert('RGB'))).mean
    assert max(error) < 15, f'Unexpected compression or orientation error: {error}'
    print('ETC1 bytes',len(tex2.image_data),'mean RGB error',error)
else:
    assert decoded.tobytes() == source_image.tobytes()
print('Verified',N,'vertices,',len(faces),'triangles, texture readback, and LOD.')
# Check every unchanged serialized object in resources.assets byte-for-byte.
for pathid, old in resource.objects.items():
    if pathid not in (1017,630):
        assert old.get_raw_data()==r2.objects[pathid].get_raw_data(), f'unexpected change to resources.assets pathID {pathid}'
print('Verified all other resources.assets object bytes unchanged.')
