#!/usr/bin/env python3
"""Generate experimental FTC4 / ETC1 textures for the supplied DLS19 ball.

Dependencies: pip install Pillow etcpak texture2ddecoder
Usage: python tools/dls19_ftc_candidate.py <winter-png> <original-ball-directory> <new-output-directory>
Originals are never modified. This is not an OBB patcher and has not been
validated in game; map roles and UV orientation remain hypotheses.
"""
import argparse
import hashlib
import json
import math
import struct
import zlib
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
import etcpak
import texture2ddecoder

COLOR = ('ball_d.ftc', 'ball_d_n_0.ftc', 'ball_d_n_1.ftc', 'ball_d_s_0.ftc', 'ball_d_s_1.ftc', 'ball_s.ftc')
NORMAL = ('ball_n.ftc', 'ball_n_0.ftc', 'ball_n_1.ftc')
MATERIAL = ('ball_m.ftc', 'ball_m_0.ftc', 'ball_m_1.ftc')

def read_template(path):
    b = path.read_bytes()
    if len(b) < 21 or b[:4] != b'FTC4':
        raise ValueError(f'{path}: unsupported FTC')
    raw_size, _, w, h, fmt, mip_count = struct.unpack_from('<IIHHHH', b, 4)
    if w != h or w not in (512, 1024) or fmt != 14 or mip_count != w.bit_length():
        raise ValueError(f'{path}: unsupported layout')
    data = zlib.decompress(b[20:])
    expected = sum(max(1,(max(1,w >> i)+3)//4)*max(1,(max(1,h >> i)+3)//4)*8 for i in range(mip_count))
    if len(data) != raw_size or len(data) != expected:
        raise ValueError(f'{path}: bad mip chain length')
    return w, h, mip_count

def encode_level(im):
    # A tiny mip still occupies one complete 4x4 ETC1 block. Extend its edge.
    w, h = im.size
    if w < 4 or h < 4:
        padded = im.resize((4, 4), Image.Resampling.NEAREST)
    else:
        padded = im
    encoded = etcpak.compress_etc1_rgb(padded.convert('RGBA').tobytes(), *padded.size)
    expected = max(1,(w+3)//4)*max(1,(h+3)//4)*8
    if len(encoded) != expected:
        raise ValueError('Encoder returned an unexpected mip length')
    return encoded

def encode_ftc(im, w, h, levels):
    im = im.convert('RGB').resize((w, h), Image.Resampling.LANCZOS)
    mips=[]
    for i in range(levels):
        size=(max(1,w>>i),max(1,h>>i))
        mip=im if i == 0 else im.resize(size, Image.Resampling.LANCZOS)
        mips.append(encode_level(mip))
    raw=b''.join(mips)
    # Offset 8 agrees to within one byte with zlib's compressed top mip size
    # for the original files. Its exact purpose is not established.
    first_size=len(zlib.compress(mips[0], 9))
    result=b'FTC4'+struct.pack('<IIHHHH',len(raw),first_size,w,h,14,levels)+zlib.compress(raw,9)
    if zlib.decompress(result[20:]) != raw:
        raise ValueError('Failed zlib round-trip')
    decoded=Image.frombytes('RGBA',(w,h),texture2ddecoder.decode_etc1(mips[0],w,h),'raw','BGRA').convert('RGB')
    rms=ImageStat.Stat(ImageChops.difference(decoded, im)).rms
    rmse=math.sqrt(sum(x*x for x in rms)/3)
    return result, decoded, rmse

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('png', type=Path)
    ap.add_argument('templates', type=Path)
    ap.add_argument('output', type=Path)
    args=ap.parse_args()
    if args.output.exists():
        raise SystemExit('Output already exists; refusing to overwrite anything')
    if args.output.resolve() == args.templates.resolve():
        raise SystemExit('Cannot overwrite templates')
    source=Image.open(args.png).convert('RGB')
    for name in (*COLOR,*NORMAL,*MATERIAL):
        read_template(args.templates / name)
    args.output.mkdir(parents=True)
    results=[]
    for role, names in [('diffuse',COLOR),('normal',NORMAL),('material',MATERIAL)]:
        image=source if role=='diffuse' else Image.new('RGB',(4,4),(128,128,255) if role=='normal' else (217,61,24))
        cache={}
        for name in names:
            spec=read_template(args.templates/name)
            if spec not in cache:
                cache[spec]=encode_ftc(image,*spec)
            result, decoded, rmse=cache[spec]
            (args.output/name).write_bytes(result)
            results.append({'name':name,'role':role,'size':list(spec[:2]),'mips':spec[2], 'bytes':len(result),'sha256':hashlib.sha256(result).hexdigest(),'etc1_rgb_rmse':round(rmse,3)})
            if name=='ball_d.ftc': decoded.save(args.output/'decoded-diffuse-preview.png')
    (args.output/'manifest.json').write_text(json.dumps({'experimental':True,'warnings':['Not game tested.','UV orientation and map assignment are not verified.','Normal maps are neutral and material maps use a constant approximate original color, not authentic Winter maps.','FTC header offset 8 is inferred as compressed top-mip size.'], 'textures':results},indent=2)+'\n')
    print(json.dumps(results,indent=2))

if __name__=='__main__':
    main()
