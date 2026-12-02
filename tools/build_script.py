"""Builds one paste-ready Apps Script file from apps-script/*.gs: plain ASCII (non-ASCII written as \\uXXXX escapes,
which JavaScript reads identically), Windows line endings, so Notepad and copy-paste cannot garble it.

Usage: python tools/build_script.py <output file>
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / 'apps-script'
PARTS = ['Rules.gs', 'Parser.gs', 'Code.gs']


def to_ascii(text):
    out = []
    for ch in text:
        cp = ord(ch)
        if cp < 128:
            out.append(ch)
        elif cp <= 0xFFFF:
            out.append('\\u%04X' % cp)
        else:
            cp -= 0x10000
            out.append('\\u%04X\\u%04X' % (0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF)))
    return ''.join(out)


def main():
    src = '\n'.join(ROOT.joinpath(p).read_text(encoding='utf8') for p in PARTS)
    src = src.replace('\r\n', '\n').replace('\r', '\n')
    out = Path(sys.argv[1])
    out.write_bytes(to_ascii(src).replace('\n', '\r\n').encode('ascii'))
    print('wrote', out, out.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()
