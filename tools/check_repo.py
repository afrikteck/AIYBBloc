#!/usr/bin/env python3
"""Vérifie qu'aucun secret ni cookie ne risque d'être publié dans le dépôt.

Usage : python3 tools/check_repo.py [fichiers...]
Sans argument, parcourt les fichiers du dépôt (hors dossiers ignorés).
Code de sortie 1 si un élément sensible est détecté.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "dist", "node_modules", "__pycache__", ".cache", "out", "profile"}
SKIP_FILES = {".DS_Store"}
FORBIDDEN_NAMES = re.compile(r"(cookie|session|profile|\.env|\.pem$|\.key$|\.xpi$|\.zip$)", re.I)
PATTERNS = [
    ("cookie Netscape", re.compile(r"^\s*\.?[a-z0-9.-]+\.(?:com|net|org|be)\s+TRUE\s+/\s+(?:TRUE|FALSE)\s+\d{9,}\s+\S+\s+\S+", re.M | re.I)),
    ("cookie de session", re.compile(r"\b(?:SID|SSID|HSID|APISID|SAPISID|__Secure-[0-9A-Za-z_-]+|LOGIN_INFO|SIDCC|__Secure-1PSID|__Secure-3PSID)\s*=")),
    ("jeton GitHub", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}")),
    ("clé privée", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("chemin local personnel", re.compile("/" + "opt/" + "ytdl-web|/" + "root/" + r"\.config/gh|/home/[a-z0-9_-]+/\.mozilla")),
]


def iter_files(args: list[str]):
    if args:
        for a in args:
            p = Path(a)
            if p.is_file():
                yield p
        return
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in files:
            if f in SKIP_FILES:
                continue
            yield Path(base) / f


def main() -> int:
    args = sys.argv[1:]
    try:
        out = subprocess.run(
            ["git", "-C", str(ROOT), "ls-files", "--cached", "--others", "--exclude-standard"],
            capture_output=True, text=True, check=False,
        ).stdout.splitlines()
        if not args and out:
            candidates = [ROOT / x for x in out if (ROOT / x).is_file()]
        else:
            candidates = list(iter_files(args))
    except Exception:
        candidates = list(iter_files(args))

    problems: list[str] = []
    for path in candidates:
        rel = path.relative_to(ROOT) if str(path).startswith(str(ROOT)) else path
        if FORBIDDEN_NAMES.search(path.name):
            problems.append(f"{rel} : nom de fichier sensible (cookies/session/profil/archive)")
            continue
        if path.stat().st_size > 2_000_000:
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for name, rx in PATTERNS:
            m = rx.search(text)
            if m:
                line = text[: m.start()].count("\n") + 1
                problems.append(f"{rel}:{line} : {name}")

    if problems:
        print("[ERREUR] éléments sensibles détectés — commit refusé :", file=sys.stderr)
        for p in problems:
            print("  - " + p, file=sys.stderr)
        return 1
    print(f"[ok] {len(candidates)} fichier(s) vérifié(s), aucun secret détecté")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
