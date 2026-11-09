"""Where the squashfs starts in a type-2 AppImage, without running it: the end of the ELF runtime,
which is e_shoff + e_shentsize * e_shnum. Prints the offset and checks the squashfs magic there.
Run with python3 -I appimage-offset.py <file>."""
import struct
import sys

with open(sys.argv[1], 'rb') as f:
    head = f.read(64)
    assert head[:4] == b'\x7fELF' and head[4] == 2, 'not a 64-bit ELF'
    (shoff,) = struct.unpack_from('<Q', head, 0x28)
    shentsize, shnum = struct.unpack_from('<HH', head, 0x3A)
    offset = shoff + shentsize * shnum
    f.seek(offset)
    magic = f.read(4)
    f.seek(0x8)
    ai = f.read(3)
print(offset, 'squashfs magic ok' if magic == b'hsqs' else f'magic {magic!r}', 'AI type', ai[2])
