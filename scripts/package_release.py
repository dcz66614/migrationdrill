#!/usr/bin/env python3
# P041-FIX-FR1-04 (P2-R1-01) — release packager.
#
# Builds the frozen release package from the STAGED git tree (the exact
# tree that will become the freeze commit):
#   08_release/MigrationDrill_RC.zip  — every tracked file except
#     08_release/ itself (release metadata lives alongside the ZIP,
#     never inside it; see scripts/verify_release.mjs).
#   08_release/SOURCE_MANIFEST.csv   — path,sha256,bytes per ZIP entry.
#   08_release/SHA256SUMS.txt       — "<sha256>  <path>" per ZIP entry.
#
# Why Python zipfile and not `zip` CLI (the T014 tool): the T014 ZIP
# stored the em-dash filename
#   evidence/tests/test-results/...-orker-—-recorded-limitation-chromium/trace.zip
# as raw UTF-8 bytes WITHOUT the UTF-8 flag (general-purpose bit 11),
# so Python's standard zipfile decoder read it as CP437 ("-orker-ΓÇö-")
# and the GPT R1 filename check came out 281/282. Python's zipfile
# module sets bit 11 automatically for every non-ASCII filename, so a
# ZIP built here decodes identically under `unzip` and under Python
# zipfile. Filenames are NOT renamed — the em-dash stays.
#
# Determinism: entries are sorted (git ls-files order), each entry
# gets a fixed 1980-01-01 timestamp and 0644 permissions, so rebuilding
# the same tree yields a byte-identical ZIP. File contents are read
# from the git INDEX (`git show :path`), never from the working tree,
# so the ZIP is exactly the staged tree.
#
# Usage: stage the freeze files first (`git add ...`), then
#   python3 scripts/package_release.py
# Exit 0 prints the ZIP file count, bytes and SHA-256. The script
# refuses when a tracked file outside 08_release/ is modified on disk
# but not staged (the ZIP is built from the index, so disk/index drift
# would make the package disagree with the tree being frozen).

import csv
import hashlib
import io
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RELEASE_DIR = ROOT / "08_release"
ZIP_PATH = RELEASE_DIR / "MigrationDrill_RC.zip"
MANIFEST_PATH = RELEASE_DIR / "SOURCE_MANIFEST.csv"
SUMS_PATH = RELEASE_DIR / "SHA256SUMS.txt"

# Fixed entry timestamp (ZIP epoch) + permissions: reproducible builds.
FIXED_DATE = (1980, 1, 1, 0, 0, 0)
FIXED_PERMS = 0o644 << 16


def run_git(args):
    # -c core.quotepath=false: non-ASCII paths (the em-dash Playwright
    # directory, P2-R1-01) must come back as raw UTF-8, not as quoted
    # octal escapes ("\342\200\224"), or `git show :path` fails on the
    # literal backslash sequence.
    out = subprocess.run(
        ["git", "-c", "core.quotepath=false", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return out.stdout


def main():
    # Refuse when a tracked file is modified on disk but not staged:
    # the ZIP is built from the index, so disk/index drift would make
    # the "frozen" package disagree with the working tree. Paths under
    # 08_release/ are exempt: the script itself regenerates them
    # deterministically, so their on-disk state is never an input.
    status = run_git(["status", "--porcelain"])
    unstaged = [
        line
        for line in status.splitlines()
        if len(line) > 3
        and line[1] != " "
        and not line.startswith("??")
        and not line[3:].startswith("08_release/")
    ]
    if unstaged:
        print(
            "refusing: unstaged modifications present (stage them first):",
            file=sys.stderr,
        )
        for line in unstaged:
            print(f"  {line}", file=sys.stderr)
        return 1

    files = [
        p
        for p in run_git(["ls-files", "--cached"]).splitlines()
        if p and not p.startswith("08_release/")
    ]
    if not files:
        print("refusing: no tracked files found", file=sys.stderr)
        return 1
    if len(set(files)) != len(files):
        print("refusing: duplicate paths in git ls-files", file=sys.stderr)
        return 1

    entries = []  # (path, sha256, bytes)
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in files:
            data = subprocess.run(
                ["git", "show", f":{path}"],
                cwd=ROOT,
                capture_output=True,
                check=True,
            ).stdout
            info = zipfile.ZipInfo(filename=path, date_time=FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = FIXED_PERMS
            info.create_system = 3  # Unix
            zf.writestr(info, data)
            entries.append(
                (path, hashlib.sha256(data).hexdigest(), len(data))
            )
    zip_bytes = zip_buf.getvalue()

    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    ZIP_PATH.write_bytes(zip_bytes)
    with open(MANIFEST_PATH, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["path", "sha256", "bytes"])
        for path, sha, n in entries:
            w.writerow([path, sha, n])
    with open(SUMS_PATH, "w", encoding="utf-8", newline="") as f:
        for path, sha, _ in entries:
            f.write(f"{sha}  {path}\n")

    # Self-check: the fresh ZIP must decode identically under Python's
    # zipfile (the decoder GPT R1 used) — every name must round-trip
    # byte-for-byte against the manifest, including non-ASCII names.
    with zipfile.ZipFile(ZIP_PATH) as zf:
        names = zf.namelist()
        bad_flags = [
            i.filename for i in zf.infolist()
            if any(ord(c) > 127 for c in i.filename)
            and not (i.flag_bits & 0x800)
        ]
    manifest_paths = [p for p, _, _ in entries]
    assert names == manifest_paths, "ZIP entry order/names != manifest"
    assert not bad_flags, f"non-ASCII entries without UTF-8 flag: {bad_flags}"

    print(f"files: {len(entries)}")
    print(f"zip bytes: {len(zip_bytes)}")
    print(f"zip sha256: {hashlib.sha256(zip_bytes).hexdigest()}")
    print(f"wrote {ZIP_PATH}")
    print(f"wrote {MANIFEST_PATH} ({len(entries)} entries)")
    print(f"wrote {SUMS_PATH} ({len(entries)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
