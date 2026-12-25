#!/usr/bin/env python3
"""Construit les paquets AIYBBloc pour Firefox et Chromium (sans dépendance).

Sorties :
  dist/firefox/                         extension décompressée (about:debugging)
  dist/AIYBBloc-<version>-firefox.zip   archive installable (signature web-ext)
  dist/chrome/                          extension décompressée (chrome://extensions)
  dist/AIYBBloc-<version>-chrome.zip    archive pour le Chrome Web Store
"""
from __future__ import annotations

import argparse
import json
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INCLUDE = ["src", "icons", "filters", "LICENSE", "README.md", "docs"]


def copy_tree(dest: Path) -> None:
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    for rel in INCLUDE:
        src = ROOT / rel
        if not src.exists():
            continue
        if src.is_dir():
            shutil.copytree(src, dest / rel, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        else:
            shutil.copy2(src, dest / rel)


def zip_dir(src: Path, out_zip: Path) -> None:
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(src.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(src).as_posix())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(ROOT / "dist"))
    args = ap.parse_args()
    out = Path(args.out)
    base_manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    version = base_manifest["version"]

    # --- Firefox (page d'arrière-plan événementielle, pas de service worker) ---
    fx_manifest = json.loads(json.dumps(base_manifest))
    bg = fx_manifest.get("background", {})
    bg.pop("service_worker", None)
    bg["scripts"] = ["src/lib/rules.js", "src/background.js"]
    fx_manifest["background"] = bg
    gecko = fx_manifest.setdefault("browser_specific_settings", {}).setdefault("gecko", {})
    gecko["strict_min_version"] = "140.0"
    gecko.setdefault("data_collection_permissions", {"required": ["none"]})
    fx_dir = out / "firefox"
    copy_tree(fx_dir)
    (fx_dir / "manifest.json").write_text(json.dumps(fx_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    zip_dir(fx_dir, out / f"AIYBBloc-{version}-firefox.zip")
    print(f"[ok] Firefox : {fx_dir} + {out / f'AIYBBloc-{version}-firefox.zip'}")

    # --- Chromium (service worker) ---
    cr_manifest = json.loads(json.dumps(base_manifest))
    bg = cr_manifest.get("background", {})
    bg.pop("scripts", None)
    bg["service_worker"] = "src/background.js"
    cr_manifest["background"] = bg
    cr_manifest.pop("browser_specific_settings", None)
    cr_dir = out / "chrome"
    copy_tree(cr_dir)
    (cr_dir / "manifest.json").write_text(json.dumps(cr_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    zip_dir(cr_dir, out / f"AIYBBloc-{version}-chrome.zip")
    print(f"[ok] Chrome  : {cr_dir} + {out / f'AIYBBloc-{version}-chrome.zip'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
