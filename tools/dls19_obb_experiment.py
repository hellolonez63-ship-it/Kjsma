#!/usr/bin/env python3
"""Build and independently verify an experimental DLS 19 OBB copy.

Only the exact researched OBB and its 13 ball/ entries are supported.
This does not establish the FTTM/FTC encoding or in-game compatibility.
Usage: python3 tools/dls19_obb_experiment.py ORIGINAL.obb CANDIDATE_DIR NEW.obb
"""
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

EXPECTED_OBB = 'e77fc85bf10cc2451aefe21581ad0246b49058a0628243bde6d15b39e2372867'
NAMES = ('ball.ftm','ball_d.ftc','ball_d_n_0.ftc','ball_d_n_1.ftc','ball_d_s_0.ftc','ball_d_s_1.ftc','ball_m.ftc','ball_m_0.ftc','ball_m_1.ftc','ball_n.ftc','ball_n_0.ftc','ball_n_1.ftc','ball_s.ftc')
CHUNK=4*1024*1024

def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(CHUNK), b''): h.update(b)
    return h.hexdigest()

def copybytes(src,dst,count):
    while count:
        b=src.read(min(CHUNK,count))
        if not b: raise ValueError('Unexpected EOF')
        dst.write(b); count-=len(b)

def archive(f, base, length):
    f.seek(base)
    header=f.read(16)
    if len(header)!=16: raise ValueError('Missing KPX header')
    magic, nd, nf, ns=struct.unpack('<4sIII',header)
    if magic!=b'\x00KPX' or nd>10000 or nf>100000 or ns>16*1024*1024: raise ValueError('Unsupported KPX index')
    dirs=[struct.unpack('<IIIII',f.read(20)) for _ in range(nd)]
    files=[struct.unpack('<IIIIII',f.read(24)) for _ in range(nf)]
    names=f.read(ns)
    if len(names)!=ns: raise ValueError('Truncated string table')
    table_end=16+nd*20+nf*24+ns
    def name(offset):
        if offset>=len(names): raise ValueError('Bad name offset')
        end=names.find(b'\0',offset)
        if end<0: raise ValueError('Unterminated name')
        return names[offset:end].decode('utf-8')
    paths={}
    def visit(idx,prefix,active):
        if idx in active or idx>=len(dirs): raise ValueError('Invalid directory tree')
        n,fc,dc,fs,ds=dirs[idx]
        if fs+fc>nf or ds+dc>nd: raise ValueError('Invalid directory ranges')
        path = prefix if idx == 0 else prefix+('/' if prefix else '')+name(n)
        for i in range(fs,fs+fc):
            full=(path+'/' if path else '')+name(files[i][0])
            if full in paths: raise ValueError('Duplicate path')
            paths[full]=i
        for j in range(ds,ds+dc): visit(j,path,active|{idx})
    visit(0,'',set())
    if len(paths)!=nf: raise ValueError('Not all entries reachable')
    for e in files:
        _,size,off,flags,_,compressed=e
        stored=compressed if flags==1 else size
        if flags not in (0,1) or off<table_end or off+stored>length: raise ValueError('Unsupported entry range')
    return {'dirs':dirs,'entries':files,'paths':paths,'table_end':table_end,'file_index':base+16+nd*20}

def main():
    if len(sys.argv)!=4: raise SystemExit(__doc__)
    src,pack,out=map(Path,sys.argv[1:])
    if src.resolve()==out.resolve() or out.exists(): raise SystemExit('Refusing to overwrite input or existing output')
    if digest(src)!=EXPECTED_OBB: raise SystemExit('Original OBB hash does not match researched version')
    originals={name:(pack/name).read_bytes() for name in NAMES}
    if originals['ball.ftm'][8:12]!=b'FTTM': raise ValueError('Not FTTM')
    for name in NAMES[1:]:
        b=originals[name]
        if b[:4]!=b'FTC4' or len(b)<21: raise ValueError('Not FTC4: '+name)
        raw_size,_,w,h,fmt,mips=struct.unpack_from('<IIHHHH',b,4)
        if w!=h or w not in (512,1024) or fmt!=14 or mips!=w.bit_length() or len(zlib.decompress(b[20:]))!=raw_size: raise ValueError('Invalid FTC4: '+name)
    with src.open('rb') as f:
        total=src.stat().st_size
        root=archive(f,0,total)
        mid=root['paths']['data/models.pak']; model=root['entries'][mid]
        if model[2]!=9634368 or model[1]!=239372720 or model[3]!=0: raise ValueError('Unexpected models archive')
        base, length=model[2],model[1]; end=base+length
        nested=archive(f,base,length)
        expected_paths={f'ball/{n}' for n in NAMES}
        if {p for p in nested['paths'] if p.startswith('ball/')} != expected_paths: raise ValueError('Ball paths not found or changed')
        replacements=[]; cursor=length
        for name in NAMES:
            idx=nested['paths'][f'ball/{name}']; old=nested['entries'][idx]; raw=originals[name]
            flags=1 if name.endswith('.ftm') else 0
            if old[3]!=flags: raise ValueError('Unexpected storage mode '+name)
            stored=zlib.compress(raw,9) if flags else raw
            aligned=(cursor+3)&~3
            replacements.append((name,idx,raw,stored,aligned,flags));cursor=aligned+len(stored)
        new_length=(cursor+3)&~3; delta=new_length-length
        # Existing index and file bytes remain where they were within models.pak.
        with out.open('xb+') as o:
            f.seek(0);copybytes(f,o,end)
            for name,idx,raw,stored,off,flags in replacements:
                o.write(b'\0'*(base+off-o.tell()));o.write(stored)
            o.write(b'\0'*(base+new_length-o.tell()))
            f.seek(end);copybytes(f,o,total-end)
            # Update only size/offset/compression fields of the 13 nested entries.
            for name,idx,raw,stored,off,flags in replacements:
                old=nested['entries'][idx]; e=(old[0],len(raw),off,flags,old[4],len(stored) if flags else 0)
                o.seek(nested['file_index']+idx*24);o.write(struct.pack('<IIIIII',*e))
            # Models grows; root files after it shift by exactly delta.
            for idx,e in enumerate(root['entries']):
                fields=list(e)
                if idx==mid: fields[1]=new_length
                elif fields[2]>=end: fields[2]+=delta
                elif fields[2]+(fields[5] if fields[3]==1 else fields[1])>base: raise ValueError('Overlapping root files')
                o.seek(root['file_index']+idx*24);o.write(struct.pack('<IIIIII',*fields))
    # Full verification: re-read indexes, compare all old model bytes after its
    # index, all unrelated root payloads, and decode each replacement entry.
    with src.open('rb') as a,out.open('rb') as b:
        r=archive(b,0,out.stat().st_size); m=r['entries'][mid]
        n=archive(b,m[2],m[1]); selected={item[1] for item in replacements}
        if len(n['entries'])!=len(nested['entries']) or r['paths']!=root['paths'] or n['paths']!=nested['paths']: raise ValueError('Index tree changed')
        for i,e in enumerate(nested['entries']):
            if i not in selected and e!=n['entries'][i]: raise ValueError('Unrelated nested entry changed')
        for name,idx,raw,stored,off,flags in replacements:
            e=n['entries'][idx]
            if e[1]!=len(raw) or e[2]!=off or e[3]!=flags: raise ValueError('Bad replacement index '+name)
            b.seek(base+off);actual=b.read(len(stored)); actual=zlib.decompress(actual) if flags else actual
            if actual!=raw: raise ValueError('Bad replacement bytes '+name)
        def same(pos_a,pos_b,size):
            a.seek(pos_a);b.seek(pos_b)
            while size:
                count=min(size,CHUNK)
                if a.read(count)!=b.read(count): raise ValueError('Unrelated payload changed')
                size-=count
        same(base+nested['table_end'],base+nested['table_end'],length-nested['table_end'])
        for i,e in enumerate(root['entries']):
            if i!=mid:
                new=r['entries'][i]; same(e[2],new[2],e[5] if e[3]==1 else e[1])
    print(json.dumps({'output':str(out),'original_sha256':EXPECTED_OBB,'output_sha256':digest(out),'output_bytes':out.stat().st_size,'models_growth_bytes':delta,'verified_replacements':[x[0] for x in replacements],'warning':'Experimental files and archive; game runtime and texture mapping not validated.'},indent=2))

if __name__=='__main__': main()
