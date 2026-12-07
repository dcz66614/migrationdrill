#!/usr/bin/env python3
# P041-FIX-FR1-04 (P2-R1-01) — ZIP filename reader (Python decoder view).
#
# Prints, as one JSON object, the filenames Python's standard zipfile
# decoder sees in a ZIP, plus any non-ASCII entry that lacks the UTF-8
# flag (general-purpose bit 11). Used by scripts/verify_release.mjs
# as the cross-decoder check: `unzip` and Python must agree verbatim
# on every filename, or the package fails verification (the T014 ZIP
# passed `unzip` but failed GPT R1's Python-side check 281/282).
#
# Usage: python3 scripts/zipfile_names.py <zip-path>
# Output: {"names": [...], "no_utf8_flag": [...]}

import json
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as zf:
    print(
        json.dumps(
            {
                "names": zf.namelist(),
                "no_utf8_flag": [
                    i.filename
                    for i in zf.infolist()
                    if any(ord(c) > 127 for c in i.filename)
                    and not (i.flag_bits & 0x800)
                ],
            }
        )
    )
