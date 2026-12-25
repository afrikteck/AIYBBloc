#!/usr/bin/env python3
"""Calibration des filtres sur de vraies recherches YouTube.

Recherche des requêtes volontairement ambiguës (tutoriels IA, actualités IA,
contenus non-IA) puis lit le label officiel de chaque vidéo. Le fichier produit
est ensuite évalué par tools/calibrate_eval.mjs pour repérer les faux positifs
des mots-clés et de la liste de chaînes.

Usage :
  python3 tools/calibrate.py --limit 10 --workers 4
  node tools/calibrate_eval.mjs
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_client  # noqa: E402

DEFAULT_QUERIES = [
    "jazz music",
    "lofi hip hop radio",
    "asmr pluie",
    "histoire de france",
    "tuto guitare debutant",
    "recette facile",
    "documentaire nature",
    "musique relaxante",
    "ai news",
    "ai tools review",
    "how to use chatgpt",
    "midjourney tutorial",
    "suno ai tutorial",
    "ai music tutorial",
    "ia actualite",
    "tutoriel intelligence artificielle",
]


def check(job: dict) -> dict:
    client = yt_client.thread_client()
    out = dict(job)
    for attempt in range(2):
        try:
            info = client.next_info(job["video_id"])
            if info.get("disclosure") is None:
                alt = client.watch_html_info(job["video_id"])
                if alt:
                    info["disclosure"] = alt.get("disclosure")
            out.update(info)
            break
        except Exception as exc:  # noqa: BLE001
            out["error"] = str(exc)
            time.sleep(1.2 + attempt)
    time.sleep(0.05)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--queries", nargs="*")
    ap.add_argument("--limit", type=int, default=10)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--out", default="tools/out/calibration.json")
    args = ap.parse_args()
    queries = args.queries or DEFAULT_QUERIES
    client = yt_client.YTClient()
    jobs = []
    seen = set()
    for q in queries:
        try:
            results = client.search(q, limit=args.limit)
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] {q} : {exc}", file=sys.stderr)
            continue
        for it in results:
            if it["video_id"] in seen:
                continue
            seen.add(it["video_id"])
            it = dict(it)
            it["query"] = q
            jobs.append(it)
        time.sleep(0.2)
    print(f"[info] {len(jobs)} vidéos ambiguës à vérifier")
    rows = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i, fut in enumerate(concurrent.futures.as_completed([pool.submit(check, j) for j in jobs]), 1):
            try:
                rows.append(fut.result())
            except Exception as exc:  # noqa: BLE001
                print(f"[warn] {exc}", file=sys.stderr)
            if i % 25 == 0:
                print(f"[info] {i}/{len(jobs)}")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump({"generated_at": dt.datetime.now().isoformat(timespec="seconds"), "queries": queries, "videos": rows}, fh, ensure_ascii=False, indent=2)
    labeled = sum(1 for r in rows if r.get("disclosure") is True)
    print(f"[ok] {len(rows)} vidéos | {labeled} labellisées IA | {len(rows) - labeled} non labellisées")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
