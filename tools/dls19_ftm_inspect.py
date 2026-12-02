#!/usr/bin/env python3
"""Read-only probe for the supplied DLS 19 ball FTTM, not a converter.

Usage: python tools/dls19_ftm_inspect.py path/to/ball.ftm
Only the examined file layout is supported. Offsets/encodings are hypotheses;
no output here establishes that a modified FTTM will work in game.
"""
import json
import math
import struct
import sys
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit(__doc__)
b = Path(sys.argv[1]).read_bytes()
if len(b) < 356 or b[8:12] != b'FTTM':
    raise SystemExit('Not a supported FTTM file')
u32 = lambda offset: struct.unpack_from('<I', b, offset)[0]
# Observed layout on the supplied ball.ftm only. These are not a general spec.
if u32(0x44) != 49 or u32(0x70) != 288 or u32(0x13c) != 28:
    raise SystemExit('Unrecognized layout; refusing to interpret')
base = 0x44
vertex_offset = base + u32(0x70)
vertex_bytes = u32(0x74)
index_offset = base + u32(0x78)
index_bytes = u32(0x7c)
if vertex_bytes % 28 or index_bytes % 6 or index_offset != vertex_offset + vertex_bytes or index_offset + index_bytes != base + u32(0x48) or index_offset + index_bytes > len(b):
    raise SystemExit('Invalid buffer ranges')
n = vertex_bytes // 28
if n == 0 or n > 65535:
    raise SystemExit('Unsupported vertex count')
indices = struct.unpack_from(f'<{index_bytes // 2}H', b, index_offset)
if max(indices) >= n:
    raise SystemExit('Index exceeds vertex count')
vertices = [struct.unpack_from('<14h', b, vertex_offset + i * 28) for i in range(n)]
positions = [[v[k] / 32767 for k in range(3)] for v in vertices]
normals = [[v[k] / 32767 for k in range(4, 7)] for v in vertices]
lengths = lambda values: [math.sqrt(sum(x*x for x in v)) for v in values]
radii, normal_lengths = lengths(positions), lengths(normals)
print(json.dumps({
    'bytes': len(b), 'vertex_count': n, 'triangle_count': len(indices)//3,
    'vertex_offset': vertex_offset, 'vertex_stride': 28, 'index_offset': index_offset,
    'index_min': min(indices), 'index_max': max(indices),
    'normalized_position_radius_range': [min(radii), max(radii)],
    'normal_length_range': [min(normal_lengths), max(normal_lengths)],
    'warning': 'Offsets and encodings are exploratory; this does not validate writing or in-game compatibility.'
}, indent=2))
