#!/usr/bin/env python3
"""Découverte de chaînes IA sur YouTube pour AIYBBloc.

Méthode : on cherche des requêtes à forte proportion de contenu IA avec le
compte YouTube connecté (cookies locaux), puis on lit le label officiel
YouTube (« sons ou images modifiés ou générés ») sur chaque vidéo via
InnerTube /next. Une chaîne est retenue quand plusieurs de ses vidéos
portent réellement le label.

Usage :
  tools/discover.py --out tools/out/candidates.json
  tools/discover.py --write-manifest filters/manifest.json
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import random
import sys
import time
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_client  # noqa: E402

DEFAULT_QUERIES = [
    "ai generated music",
    "ai music 2026",
    "ai songs viral",
    "musique générée par IA",
    "chanson créée par IA",
    "ai cover song",
    "ai lofi music",
    "ai asmr",
    "ai generated story",
    "histoire générée par IA",
    "ai documentary",
    "documentaire ia",
    "ai art video",
    "suno ai music",
    "udio ai song",
    "ai voice song",
    "ai short film",
    "ai generated animation",
    "ai facts",
    "faceless youtube ai",
    "ai afrobeats",
    "ai amapiano",
    "ai gospel song",
    "ai rap song",
    "ai country music",
    "ai sleep story",
    "ai meditation",
    "ai kids story",
    "ai history documentary",
    "ai movie trailer",
    "ai generated short film",
    "midjourney ai art",
    "sora ai video",
    "musique IA",
    "voix IA",
    "cover IA",
    "film IA",
    "histoire pour dormir IA",
    "conte IA",
    "asmr IA",
    "ai generated documentary",
    "documentaire généré par IA",
    "faux documentaire IA",
    "ai history video",
    "film généré par IA",
    "court métrage IA",
    "dessin IA",
    "ai drawing",
    "ai generated art",
    "art généré par IA",
    "ai painting",
    "peinture IA",
    "ai comic",
    "bande dessinée IA",
    "ai anime",
    "anime IA",
    "ai animation film",
    "ai realistic video",
    "vidéo réaliste IA",
    "fausse image IA",
    "images générées par IA",
    "ai nature documentary",
    "documentaire animalier IA",
    "deepfake",
    "deepfake IA",
]


def check_video(job: dict) -> dict:
    client = yt_client.thread_client()
    vid = job["video_id"]
    out = dict(job)
    for attempt in range(2):
        try:
            info = client.next_info(vid)
            if info.get("disclosure") is None:
                alt = client.watch_html_info(vid)
                if alt:
                    info["disclosure"] = alt.get("disclosure")
            out.update(info)
            break
        except Exception as exc:  # noqa: BLE001
            out["error"] = str(exc)
            time.sleep(1.5 + attempt)
    time.sleep(0.08 + random.random() * 0.08)
    return out


def discover(queries: list[str], limit: int, workers: int) -> dict:
    client = yt_client.YTClient()
    jobs: list[dict] = []
    seen: set[str] = set()
    for q in queries:
        try:
            results = client.search(q, limit=limit)
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] recherche '{q}' : {exc}", file=sys.stderr)
            continue
        print(f"[search] {q} -> {len(results)} vidéos")
        for it in results:
            vid = it["video_id"]
            if vid in seen:
                continue
            seen.add(vid)
            it = dict(it)
            it["query"] = q
            jobs.append(it)
        time.sleep(0.25)

    print(f"[info] {len(jobs)} vidéos à vérifier…")
    results: list[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = [pool.submit(check_video, j) for j in jobs]
        for i, fut in enumerate(concurrent.futures.as_completed(futures), 1):
            try:
                results.append(fut.result())
            except Exception as exc:  # noqa: BLE001
                print(f"[warn] {exc}", file=sys.stderr)
            if i % 25 == 0:
                print(f"[info] {i}/{len(jobs)} vérifiées")

    channels: dict[str, dict] = defaultdict(dict)
    for r in results:
        cid = r.get("channel_id") or ""
        if not cid:
            continue
        c = channels.setdefault(
            cid,
            {
                "id": cid,
                "handle": r.get("handle") or "",
                "name": r.get("channel_name") or "",
                "total": 0,
                "labeled": 0,
                "labeled_titles": [],
                "queries": [],
            },
        )
        c["total"] += 1
        if r.get("handle") and not c["handle"]:
            c["handle"] = r["handle"]
        if r.get("channel_name") and not c["name"]:
            c["name"] = r["channel_name"]
        if r.get("disclosure") is True:
            c["labeled"] += 1
            c["labeled_titles"].append(r.get("title") or r.get("video_id"))
        if r.get("query") and r["query"] not in c["queries"]:
            c["queries"].append(r["query"])

    return {
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "queries": queries,
        "videos": results,
        "channels": sorted(channels.values(), key=lambda c: (-c["labeled"], -c["total"], c["name"])),
    }


def is_candidate(c: dict) -> bool:
    if c["labeled"] >= 3:
        return True
    return c["labeled"] >= 2 and c["total"] > 0 and (c["labeled"] / c["total"]) >= 0.5


def write_manifest(path: str, data: dict, min_labeled: int = 2) -> None:
    with open(path, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)
    existing = {}
    for entry in manifest.get("channels", []):
        if isinstance(entry, str):
            existing[entry] = {"id": entry}
        elif isinstance(entry, dict) and entry.get("id"):
            existing[entry["id"]] = dict(entry)
    protected = set()
    for group in ((manifest.get("allow") or {}).get("channels", []), (manifest.get("education") or {}).get("channels", [])):
        for entry in group:
            if isinstance(entry, str):
                protected.add(entry.lower())
            elif isinstance(entry, dict):
                for field in ("id", "handle", "name"):
                    if entry.get(field):
                        protected.add(str(entry[field]).lower())
    added = 0
    today = dt.date.today().isoformat()
    for c in data.get("channels", []):
        if any(c.get(field) and str(c[field]).lower() in protected for field in ("id", "handle", "name")):
            continue
        ok = c["labeled"] >= 3 or (
            c["labeled"] >= min_labeled and c["total"] > 0 and (c["labeled"] / c["total"]) >= 0.5
        )
        if not ok:
            continue
        entry = existing.get(c["id"]) or {"id": c["id"]}
        if c.get("handle"):
            entry["handle"] = c["handle"]
        if c.get("name"):
            entry["name"] = c["name"]
        entry["reason"] = f"Label IA YouTube ({c['labeled']}/{c['total']} vidéos)"
        entry["added"] = entry.get("added") or today
        existing[c["id"]] = entry
        added += 1
    manifest["channels"] = sorted(existing.values(), key=lambda e: ((e.get("name") or e.get("id") or "").lower()))
    manifest["version"] = f"{dt.date.today().strftime('%Y.%m.%d')}.{dt.datetime.now().strftime('%H%M%S')}"
    manifest["updated"] = today
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"[ok] manifeste mis à jour : {len(existing)} chaînes ({added} retenues dans ce lot), version {manifest['version']}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Découverte de chaînes IA (label YouTube)")
    ap.add_argument("--queries-file", help="fichier texte, une requête par ligne")
    ap.add_argument("--queries", nargs="*", help="requêtes à utiliser (remplace la liste par défaut)")
    ap.add_argument("--limit", type=int, default=20, help="vidéos max par requête")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--out", default="tools/out/candidates.json")
    ap.add_argument("--write-manifest", help="fusionne les candidats dans ce manifeste")
    ap.add_argument("--min-labeled", type=int, default=2)
    args = ap.parse_args()

    if args.queries_file:
        with open(args.queries_file, "r", encoding="utf-8") as fh:
            queries = [ln.strip() for ln in fh if ln.strip() and not ln.startswith("#")]
    elif args.queries:
        queries = args.queries
    else:
        queries = DEFAULT_QUERIES

    data = discover(queries, args.limit, args.workers)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)

    labeled = sum(1 for v in data["videos"] if v.get("disclosure") is True)
    unknown = sum(1 for v in data["videos"] if v.get("disclosure") is None)
    print(f"[ok] {len(data['videos'])} vidéos | {labeled} labellisées IA | {unknown} inconnues")
    cands = [c for c in data["channels"] if is_candidate(c)]
    print(f"[ok] {len(cands)} chaînes candidates (sur {len(data['channels'])})")
    for c in cands[:40]:
        print(f"  {c['labeled']:>2}/{c['total']:<2} {c['name'][:38]:<38} {c['id']} {c['handle']}")

    if args.write_manifest:
        write_manifest(args.write_manifest, data, args.min_labeled)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
