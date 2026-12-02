"""Self-contained synthetic tests for the experimental KPX index reader."""
import importlib.util
import io
import struct
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location('obb_experiment', Path(__file__).resolve().parents[1]/'tools/dls19_obb_experiment.py')
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def fixture():
    # root -> ball/ -> ball.ftm, offsets relative to beginning of container
    strings=b'root\0ball\0ball.ftm\0'
    table_end=16+2*20+24+len(strings)
    header=struct.pack('<4sIII',b'\0KPX',2,1,len(strings))
    dirs=struct.pack('<IIIII',0,0,1,0,1)+struct.pack('<IIIII',5,1,0,0,0)
    file=struct.pack('<IIIIII',10,4,table_end,0,123,0)
    return header+dirs+file+strings+b'test'

class KpxTests(unittest.TestCase):
    def test_read_paths_and_data_offset(self):
        b=fixture();result=mod.archive(io.BytesIO(b),0,len(b))
        self.assertEqual(result['paths'], {'ball/ball.ftm':0})
        entry=result['entries'][0]
        self.assertEqual(b[entry[2]:entry[2]+entry[1]],b'test')
    def test_reject_out_of_range(self):
        b=bytearray(fixture());struct.pack_into('<I',b,16+40+8,len(b))
        with self.assertRaises(ValueError):mod.archive(io.BytesIO(b),0,len(b))
    def test_reject_directory_cycle(self):
        b=bytearray(fixture());struct.pack_into('<II',b,16+4,0,1);struct.pack_into('<I',b,16+16,0)
        with self.assertRaises(ValueError):mod.archive(io.BytesIO(b),0,len(b))

if __name__=='__main__':unittest.main()
