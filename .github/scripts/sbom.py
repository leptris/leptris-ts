#!/usr/bin/env python3
"""Generate the CycloneDX 1.5 SBOM for a leptris-ts release.

Deterministic and offline: the package version and the pinned engine
version come from leptris-runtime.toml (the runtime SSOT:
`package_version` and `engine_version`; fallback package.json "version")
— nothing is fetched over the network.

- The serial number is a uuid5 derived from the canonical BOM body, so
  the same inputs always produce the same document.
- The timestamp is SOURCE_DATE_EPOCH when set; otherwise the commit date
  of HEAD (`git log -1 --format=%cI`); otherwise the epoch. A rebuild of
  the same commit therefore yields a byte-identical sbom.cdx.json.

Usage:
    python3 .github/scripts/sbom.py [--root DIR] [--output sbom.cdx.json]
                                    [--tag vX.Y.Z] [--timestamp ISO8601]

The production SBOM is attached to each GitHub release next to the wasm
assets by .github/workflows/sbom.yml (called from the release workflow's
`sbom` job, or dispatched manually for any published tag).
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import uuid
from pathlib import Path

SPEC_VERSION = "1.5"
REPO_NAME = "leptris-ts"
REPO_URL = "https://github.com/leptris/leptris-ts"
PACKAGE_NAME = "leptris"      # npm package name
PACKAGE_TYPE = "npm"          # purl type
PACKAGE_DESC = (
    "JavaScript / WebAssembly binding for the libleptris XML 1.0 / "
    "XPath 1.0 engine"
)
SITE_URL = "https://www.leptris.org"
ENGINE_REPO = "leptris/leptris"
ENGINE_REPO_URL = "https://github.com/leptris/leptris"
ENGINE_DESC = "High-performance XML parser and XPath 1.0 engine in C (libleptris)"
ENGINE_LICENSE = "MIT"
TOOL_NAME = "leptris-sbom"
TOOL_VERSION = "1"
TAG_PREFIX = ""               # release tag = v<package version>


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _toml_str(text: str, key: str) -> str | None:
    m = re.search(rf'(?m)^{re.escape(key)}\s*=\s*"([^"]*)"', text)
    return m.group(1) if m else None


def read_versions(root: Path) -> tuple[str, str]:
    """Return (package_version, engine_version) from the repository."""
    runtime = root / "leptris-runtime.toml"
    if runtime.is_file():
        toml = _read_text(runtime)
        package_version = _toml_str(toml, "package_version")
        engine_version = _toml_str(toml, "engine_version")
        if package_version and engine_version:
            return package_version, engine_version
    # Fallback: package.json version + leptris-runtime.toml engine pin.
    pkg = json.loads(_read_text(root / "package.json"))
    package_version = pkg.get("version")
    engine_version = None
    if runtime.is_file():
        engine_version = _toml_str(_read_text(runtime), "engine_version")
    if isinstance(package_version, str) and package_version and engine_version:
        return package_version, engine_version
    raise SystemExit(
        "sbom: cannot read package_version/engine_version from "
        "leptris-runtime.toml (or package.json + engine_version)"
    )


def git_commit(root: Path) -> str | None:
    try:
        out = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "HEAD"],
            capture_output=True, text=True, check=True, timeout=20,
        ).stdout.strip()
        return out or None
    except Exception:
        return None


def resolve_timestamp(root: Path, override: str | None) -> str:
    if override:
        return override
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch:
        dt = datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc)
        return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        out = subprocess.run(
            ["git", "-C", str(root), "log", "-1", "--format=%cI"],
            capture_output=True, text=True, check=True, timeout=20,
        ).stdout.strip()
        if out:
            dt = datetime.datetime.fromisoformat(out)
            if dt.tzinfo is not None:
                dt = dt.astimezone(datetime.timezone.utc)
            return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        pass
    return "1970-01-01T00:00:00Z"


def build_bom(root: Path, tag: str | None, timestamp: str | None) -> dict:
    version, engine_version = read_versions(root)
    release_tag = tag or f"{TAG_PREFIX}v{version}"
    commit = git_commit(root)
    ts = resolve_timestamp(root, timestamp)

    binding_purl = f"pkg:{PACKAGE_TYPE}/{PACKAGE_NAME}@{version}"
    engine_purl = f"pkg:github/{ENGINE_REPO}@v{engine_version}"

    engine_component = {
        "type": "library",
        "bom-ref": engine_purl,
        "group": "leptris",
        "name": "leptris",
        "version": engine_version,
        "scope": "required",
        "description": ENGINE_DESC,
        "licenses": [{"license": {"id": ENGINE_LICENSE}}],
        "purl": engine_purl,
        "externalReferences": [
            {"type": "website", "url": SITE_URL},
            {"type": "vcs", "url": ENGINE_REPO_URL},
            {
                "type": "distribution",
                "url": f"{ENGINE_REPO_URL}/releases/tag/v{engine_version}",
            },
            {"type": "issue-tracker", "url": f"{ENGINE_REPO_URL}/issues"},
        ],
        "properties": [
            {"name": "leptris:role", "value": "engine"},
            {"name": "leptris:engine-pin", "value": engine_version},
        ],
    }

    component_props = [
        {"name": "leptris:package-ecosystem", "value": PACKAGE_TYPE},
        {"name": "leptris:package-name", "value": PACKAGE_NAME},
        {"name": "leptris:engine-version", "value": engine_version},
        {"name": "leptris:engine-repository", "value": ENGINE_REPO_URL},
        {
            "name": "leptris:depends-on-engine",
            "value": (
                f"leptris-runtime.toml engine_version={engine_version} "
                "(compiled into the wasm asset)"
            ),
        },
    ]
    if commit:
        component_props.append({"name": "leptris:build-commit", "value": commit})

    bom = {
        "bomFormat": "CycloneDX",
        "specVersion": SPEC_VERSION,
        "version": 1,
        "metadata": {
            "timestamp": ts,
            "tools": {
                "components": [
                    {
                        "type": "application",
                        "name": TOOL_NAME,
                        "version": TOOL_VERSION,
                    }
                ]
            },
            "component": {
                "type": "library",
                "bom-ref": binding_purl,
                "group": "leptris",
                "name": REPO_NAME,
                "version": version,
                "description": PACKAGE_DESC,
                "licenses": [{"license": {"id": "MIT"}}],
                "purl": binding_purl,
                "externalReferences": [
                    {"type": "website", "url": SITE_URL},
                    {"type": "vcs", "url": REPO_URL},
                    {
                        "type": "distribution",
                        "url": f"{REPO_URL}/releases/tag/{release_tag}",
                    },
                    {"type": "issue-tracker", "url": f"{REPO_URL}/issues"},
                ],
                "properties": component_props,
            },
        },
        "components": [engine_component],
        "dependencies": [
            {"ref": binding_purl, "dependsOn": [engine_purl]},
            {"ref": engine_purl, "dependsOn": []},
        ],
    }

    canonical = json.dumps(bom, sort_keys=True, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(canonical).hexdigest()
    serial = uuid.uuid5(uuid.NAMESPACE_URL, f"{REPO_URL}/sbom/{release_tag}/{digest}")
    bom["serialNumber"] = f"urn:uuid:{serial}"
    return bom


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument(
        "--root",
        default=str(Path(__file__).resolve().parents[2]),
        help="repository root (default: two levels above this script)",
    )
    ap.add_argument(
        "--output",
        default="sbom.cdx.json",
        help="output path (default: sbom.cdx.json in the current directory)",
    )
    ap.add_argument("--tag", default=None, help="release tag (default: v<version>)")
    ap.add_argument(
        "--timestamp",
        default=None,
        help="metadata.timestamp override (ISO 8601 UTC); default SOURCE_DATE_EPOCH / commit date",
    )
    args = ap.parse_args(argv)

    root = Path(args.root).resolve()
    bom = build_bom(root, args.tag, args.timestamp)

    out = Path(args.output)
    out.write_text(json.dumps(bom, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(
        f"wrote {out} (CycloneDX {bom['specVersion']}, "
        f"{bom['metadata']['component']['name']} {bom['metadata']['component']['version']}, "
        f"engine {bom['components'][0]['version']})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
