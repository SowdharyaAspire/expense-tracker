"""Draws the app icons (blue square, three white rising bars) without any image library."""
import struct
import sys
import zlib
from pathlib import Path

BLUE = (37, 125, 224)
WHITE = (255, 255, 255)


def icon(size):
    rows = []
    bars = [(0.24, 0.62), (0.43, 0.45), (0.62, 0.28)]  # (left x, top y) as fractions
    bw, bottom, r = 0.14, 0.76, 0.035
    for y in range(size):
        fy = (y + 0.5) / size
        row = bytearray([0])
        for x in range(size):
            fx = (x + 0.5) / size
            c = BLUE
            for left, top in bars:
                if left <= fx <= left + bw and top <= fy <= bottom:
                    # rounded top corners
                    cx = min(max(fx, left + r), left + bw - r)
                    cy = max(fy, top + r)
                    if fy >= top + r or (fx - cx) ** 2 + (fy - cy) ** 2 <= r * r:
                        c = WHITE
            row += bytes(c)
        rows.append(bytes(row))
    raw = b''.join(rows)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    out = Path(sys.argv[1] if len(sys.argv) > 1 else 'web')
    for s in (180, 192, 512):
        (out / f'icon-{s}.png').write_bytes(icon(s))
    print('icons written to', out)
