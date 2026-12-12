#!/usr/bin/env python3
# Generates the 16-bit test files for the e2e suite (stdlib only). Run here: python3 make.py
# TIFF compression variants (LZW, PackBits, ZIP, tiled) come from libtiff's tiffcp; the outputs are committed, so the suite needs nothing.
import struct, zlib, os, subprocess, shutil
HERE = os.path.dirname(os.path.abspath(__file__))
ICC = open('/System/Library/ColorSync/Profiles/AdobeRGB1998.icc', 'rb').read()   # not sRGB: must be refused
SRGB = open('/System/Library/ColorSync/Profiles/sRGB Profile.icc', 'rb').read()  # sRGB: must be accepted
GRAD = lambda x, y: (x*1000 % 65536, y*1300 % 65536, (x+y)*500 % 65536)            # 64 x 48 gradient
NOISE = lambda x, y: tuple((x*7919 + y*104729 + k*15485863 + (x*y) * 31) % 65521 for k in range(3))  # 256 x 160: many LZW codes
def out(name, data): open(os.path.join(HERE, name), 'wb').write(data)
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
def png16(name, W=64, H=48, f=GRAD, interlaced=False, icc=None):
    def pass_rows(x0, y0, dx, dy):
        xs = range(x0, W, dx); ys = range(y0, H, dy)
        if not len(xs) or not len(ys): return b''
        body = bytearray()
        for y in ys:
            body.append(0)  # filter None
            for x in xs: body += b''.join(struct.pack('>H', v) for v in f(x, y))
        return bytes(body)
    passes = [(0,0,8,8),(4,0,8,8),(0,4,4,8),(2,0,4,4),(0,2,2,4),(1,0,2,2),(0,1,1,2)] if interlaced else [(0,0,1,1)]
    data = b''.join(pass_rows(*p) for p in passes)
    body = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 16, 2, 0, 0, 1 if interlaced else 0))
    if icc: body += chunk(b'iCCP', b'profile\x00\x00' + zlib.compress(icc))
    out(name, body + chunk(b'IDAT', zlib.compress(data)) + chunk(b'IEND', b''))
def tiff_file(name, W, H, f, icc=None):
    # little-endian, RGB 16 bit, one uncompressed strip
    pix = b''.join(struct.pack('<HHH', *f(x, y)) for y in range(H) for x in range(W))
    tags = [(256, 3, 1, W), (257, 3, 1, H), (258, 3, 3, 'bps'), (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 1, 'pix'),
            (277, 3, 1, 3), (278, 3, 1, H), (279, 4, 1, len(pix)), (284, 3, 1, 1), (339, 3, 3, 'sfmt')]
    if icc: tags.append((34675, 7, len(icc), 'icc'))
    tags.sort(key=lambda t: t[0])
    ifd_off = 8; n = len(tags); extra_off = ifd_off + 2 + 12*n + 4
    extra = struct.pack('<HHH', 16, 16, 16); sfmt = struct.pack('<HHH', 1, 1, 1); icc_b = icc or b''
    where = {'bps': extra_off, 'sfmt': extra_off + 6, 'icc': extra_off + 12 + len(sfmt) - 6 + 6}
    where['icc'] = extra_off + 12
    where['pix'] = extra_off + 12 + len(icc_b)
    blob = extra + sfmt + icc_b + pix
    fields = b''
    for tag, typ, cnt, val in tags:
        v = where[val] if isinstance(val, str) else val
        fields += struct.pack('<HHI', tag, typ, cnt) + (struct.pack('<HH', v, 0) if typ == 3 and cnt == 1 else struct.pack('<I', v))
    out(name, b'II*\x00' + struct.pack('<I', ifd_off) + struct.pack('<H', n) + fields + struct.pack('<I', 0) + blob)
def tiff_planar(name, W=64, H=48, f=GRAD):
    planes = [b''.join(struct.pack('<H', f(x, y)[k]) for y in range(H) for x in range(W)) for k in range(3)]
    n = 11; extra_off = 8 + 2 + 12*n + 4
    bps, sfmt, offs, cnts = extra_off, extra_off + 6, extra_off + 12, extra_off + 24
    start = extra_off + 36; starts = []
    for p in planes: starts.append(start); start += len(p)
    blob = struct.pack('<HHH', 16, 16, 16) + struct.pack('<HHH', 1, 1, 1) + struct.pack('<III', *starts) + struct.pack('<III', *map(len, planes)) + b''.join(planes)
    tags = [(256, 3, 1, W), (257, 3, 1, H), (258, 3, 3, bps), (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 3, offs), (277, 3, 1, 3),
            (278, 3, 1, H), (279, 4, 3, cnts), (284, 3, 1, 2), (339, 3, 3, sfmt)]
    fields = b''.join(struct.pack('<HHI', t, typ, cnt) + (struct.pack('<HH', v, 0) if typ == 3 and cnt == 1 else struct.pack('<I', v)) for t, typ, cnt, v in tags)
    out(name, b'II*\x00' + struct.pack('<I', 8) + struct.pack('<H', n) + fields + struct.pack('<I', 0) + blob)
png16('png16.png'); png16('png16-interlaced.png', interlaced=True); png16('png16-adobe-icc.png', icc=ICC); png16('png16-srgb-icc.png', icc=SRGB)
png16('png16-big.png', 256, 160, NOISE)
tiff_file('tif16-strip.tif', 64, 48, GRAD); tiff_file('tif16-adobe-icc.tif', 64, 48, GRAD, icc=ICC); tiff_file('tif16-srgb-icc.tif', 64, 48, GRAD, icc=SRGB)
tiff_file('tif16-big.tif', 256, 160, NOISE); tiff_planar('tif16-planar.tif')
TC = shutil.which('tiffcp') or '/opt/homebrew/bin/tiffcp'
if os.path.exists(TC):
    src = os.path.join(HERE, 'tif16-big.tif')
    for name, args in [('tif16-lzw.tif', ['-c', 'lzw']), ('tif16-packbits.tif', ['-c', 'packbits']), ('tif16-zip.tif', ['-c', 'zip']),
                       ('tif16-tiled.tif', ['-c', 'none', '-t', '-w', '32', '-l', '32']), ('tif16-lzw-tiled.tif', ['-c', 'lzw', '-t', '-w', '32', '-l', '32'])]:
        subprocess.run([TC] + args + [src, os.path.join(HERE, name)], check=True)
print('done')
