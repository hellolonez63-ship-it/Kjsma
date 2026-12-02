"""Offline format/codec checks; run with Python dependencies from DLS19-EXPERIMENT.md."""
import importlib.util
import math
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

spec = importlib.util.spec_from_file_location('candidate', Path(__file__).resolve().parents[1] / 'tools/dls19_ftc_candidate.py')
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
from PIL import Image

class FtcTests(unittest.TestCase):
    def test_mips_header_and_independent_decode(self):
        image = Image.new('RGB', (512, 512), (230, 70, 20))
        data, decoded, rmse = candidate.encode_ftc(image, 512, 512, 10)
        self.assertEqual(data[:4], b'FTC4')
        raw_length, top_compressed, w, h, fmt, levels = struct.unpack_from('<IIHHHH', data, 4)
        self.assertEqual((raw_length,w,h,fmt,levels), (174776,512,512,14,10))
        raw = zlib.decompress(data[20:])
        self.assertEqual(len(raw), raw_length)
        self.assertEqual(top_compressed,len(zlib.compress(raw[:512*512//2],9)))
        self.assertLess(rmse, 10)
        self.assertTrue(all(abs(a-b)<10 for a,b in zip(decoded.getpixel((20,20)),(230,70,20))))
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'test.ftc'
            p.write_bytes(data)
            self.assertEqual(candidate.read_template(p), (512,512,10))
            p.write_bytes(data[:15])
            with self.assertRaises(ValueError): candidate.read_template(p)

    def test_minimum_mip_block_size(self):
        for dim in (1,2,4,8):
            self.assertEqual(len(candidate.encode_level(Image.new('RGB',(dim,dim)))), max(1,math.ceil(dim/4))**2*8)

if __name__ == '__main__': unittest.main()
