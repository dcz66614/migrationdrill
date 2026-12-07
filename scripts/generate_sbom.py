#!/usr/bin/env python3
# P041-FIX-FR1-04 — SBOM regenerator (replaces the ad-hoc T014 step).
#
# Regenerates 08_release/SBOM.json (CycloneDX 1.5) from
# package-lock.json (lockfileVersion 3) plus the installed
# node_modules tree, reproducing the T014 SBOM's rules exactly:
#   - one component per lockfile package (root entry excluded), sorted
#     by name: type library, name, version, purl
#     (pkg:npm/<name>@<version>, "/" in scoped names as %2F),
#     scope "required" iff the lockfile entry has no "dev": true
#     (the 4 production packages), else "optional";
#   - licenses read from the INSTALLED package.json on disk; a package
#     that is in the lockfile but not installed on this platform (the
#     50 optional platform packages, e.g. @esbuild/darwin-arm64) gets
#     no licenses key and a properties note saying its license was not
#     read from local disk (GPT R1 §7.3: those 50 must not be presented
#     as license-checked);
#   - metadata.component is the application itself (migrationdrill
#     0.1.0, MIT); metadata.properties names the lockfile.
#
# Usage: python3 scripts/generate_sbom.py
# The metadata timestamp is the regeneration time, so the SBOM bytes
# change on every run even when the components are identical.

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
LOCK_PATH = ROOT / "package-lock.json"
NODE_MODULES = ROOT / "node_modules"
SBOM_PATH = ROOT / "08_release" / "SBOM.json"

NOT_INSTALLED_NOTE = (
    "optional platform package, not installed on linux-x64 "
    "\u2014 license not read from local disk"
)


def purl(name, version):
    return f"pkg:npm/{quote(name, safe='@')}@{version}"


def main():
    lock = json.loads(LOCK_PATH.read_text(encoding="utf-8"))
    packages = lock.get("packages", {})
    app = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))

    components = []
    for path in sorted(p for p in packages if p):
        entry = packages[path]
        name = path[len("node_modules/"):]
        version = entry["version"]
        component = {
            "type": "library",
            "name": name,
            "version": version,
            "purl": purl(name, version),
            "scope": "required" if not entry.get("dev") else "optional",
        }
        pkg_json = NODE_MODULES / name / "package.json"
        if pkg_json.is_file():
            installed = json.loads(pkg_json.read_text(encoding="utf-8"))
            lic = installed.get("license")
            if isinstance(lic, str) and lic:
                component["licenses"] = [{"license": {"id": lic}}]
            elif isinstance(lic, dict) and lic.get("type"):
                component["licenses"] = [{"license": {"id": lic["type"]}}]
            # A package with no usable license field keeps no licenses
            # key (same as the T014 SBOM's treatment of unreadable
            # licenses); the absence is visible, not silently filled.
        else:
            component["properties"] = [
                {"name": "license-status", "value": NOT_INSTALLED_NOTE}
            ]
        components.append(component)

    timestamp = (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )
    sbom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "tools": [
                {
                    "vendor": "P041-FIX-FR1-04",
                    "name": "sbom-generator",
                    "version": "1.0",
                }
            ],
            "component": {
                "type": "application",
                "name": "migrationdrill",
                "version": app.get("version", "0.1.0"),
                "licenses": [{"license": {"id": "MIT"}}],
            },
            "properties": [
                {
                    "name": "lockfile",
                    "value": f"package-lock.json (lockfileVersion {lock.get('lockfileVersion')})",
                }
            ],
        },
        "components": components,
    }
    SBOM_PATH.parent.mkdir(parents=True, exist_ok=True)
    SBOM_PATH.write_text(
        json.dumps(sbom, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    installed = sum(1 for c in components if "licenses" in c)
    print(f"components: {len(components)} (licenses read: {installed})")
    print(f"wrote {SBOM_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
