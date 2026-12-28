"""Confirm a signed APK contains its actual native class definitions (not just manifest/strings)."""
import struct, sys, zipfile
from pathlib import Path
REQUIRED = {'MainActivity', 'MainActivity$Bridge', 'GoogleAuth', 'SessionVault', 'BuildConfig'}
ROOT = 'Lfinance/lifemap/pocket/'

def classes(dex):
    assert dex[:4] == b'dex\n', 'Invalid DEX header'
    # Standard DEX header: strings, types and class definitions. Class definitions,
    # unlike descriptor references, prove the native code was actually packaged.
    string_count, string_off, type_count, type_off = struct.unpack_from('<4I', dex, 0x38)
    count, offset = struct.unpack_from('<2I', dex, 0x60)
    for i in range(count):
        type_id, = struct.unpack_from('<I', dex, offset + i*32)
        assert type_id < type_count
        string_id, = struct.unpack_from('<I', dex, type_off + type_id*4)
        assert string_id < string_count
        pos, = struct.unpack_from('<I', dex, string_off + string_id*4)
        # Skip unsigned LEB128 length, then read ASCII class descriptor bytes.
        while dex[pos] & 0x80: pos += 1
        pos += 1
        yield dex[pos:dex.index(0,pos)].decode('utf8','replace')

def main(path):
    with zipfile.ZipFile(path) as z:
        definitions = {c for item in z.namelist() if item.startswith('classes') and item.endswith('.dex') for c in classes(z.read(item))}
        missing = {name for name in REQUIRED if ROOT+name+';' not in definitions}
        assert not missing, f'{path}: missing native classes {sorted(missing)}'
    print(f'{Path(path).name}: native DEX definitions verified ({len(REQUIRED)} required)')
if __name__ == '__main__': main(sys.argv[1])

