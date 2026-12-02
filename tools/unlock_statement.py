"""Unlock a password-protected bank statement (.xlsx/.xls) and save it as a CSV next to it.

Run it yourself: python tools/unlock_statement.py <statement.xlsx>
The password is typed into this window only (hidden), used in memory, and never saved or printed.
"""
import csv
import getpass
import io
import sys
from pathlib import Path

import msoffcrypto
import openpyxl


def main():
    if len(sys.argv) < 2:
        print('Usage: python unlock_statement.py <statement.xlsx>')
        return 1
    src = Path(sys.argv[1])
    out = src.with_name(src.stem + '-unlocked.csv')
    with open(src, 'rb') as f:
        office = msoffcrypto.OfficeFile(f)
        data = io.BytesIO()
        if office.is_encrypted():
            for attempt in range(3):
                pw = getpass.getpass('Statement password (typing is hidden), then Enter: ')
                try:
                    office.load_key(password=pw)
                    office.decrypt(data)
                    break
                except Exception:
                    print('That password did not work.' + (' Try again.' if attempt < 2 else ''))
                    data = io.BytesIO()
            else:
                return 1
            finally_pw = None  # drop the reference
            pw = finally_pw
        else:
            f.seek(0)
            data.write(f.read())
    data.seek(0)
    wb = openpyxl.load_workbook(data, data_only=True, read_only=True)
    ws = wb.worksheets[0]
    with open(out, 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.writer(fh)
        for row in ws.iter_rows(values_only=True):
            w.writerow(['' if v is None else (v.strftime('%d/%m/%Y') if hasattr(v, 'strftime') else v) for v in row])
    print('Saved (no password):', out)
    print('Import this CSV in the app: Settings > Import bank statement > SBI.')
    return 0


if __name__ == '__main__':
    code = main()
    input('Press Enter to close this window.')
    sys.exit(code)
