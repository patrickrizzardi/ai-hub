# Throwaway: writes a 320x200 checker/gradient PNG (stdlib only). python3 -I mkpng.py <out.png>
import struct, sys, zlib

W, H = 320, 200
rows = b''
for y in range(H):
    row = b'\x00'
    for x in range(W):
        r = int(255 * x / W)
        g = int(255 * y / H)
        b = 200 if (x // 20 + y // 20) % 2 else 60
        row += bytes((r, g, b))
    rows += row


def chunk(t, d):
    c = struct.pack('>I', len(d)) + t + d
    return c + struct.pack('>I', zlib.crc32(t + d) & 0xFFFFFFFF)


png = (b'\x89PNG\r\n\x1a\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(rows))
       + chunk(b'IEND', b''))
open(sys.argv[1], 'wb').write(png)
