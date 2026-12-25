#!/usr/bin/env python3
"""Vérifie des chaînes IA en lisant leurs dernières vidéos sur YouTube.

Pour chaque chaîne candidate, on récupère les vidéos de l'onglet « Vidéos »,
puis on lit le label officiel YouTube (article 15447836) sur chacune via
InnerTube /next. Une chaîne n'est retenue que si plusieurs de ses vidéos
récentes portent réellement le label.

Usage :
  tools/verify_channels.py --source manifest --max-videos 10
  tools/verify_channels.py --source candidates --from-candidates \\
      --write-manifest filters/manifest.json
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.parse
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_client  # noqa: E402

CONTENT_ID_RE = re.compile(r'"contentId":"([A-Za-z0-9_-]{11})"')


def channel_url(entry: dict) -> str:
    handle = entry.get("handle") or ""
    if handle:
        handle = handle if handle.startswith("@") else "@" + handle
        handle = urllib.parse.quote(urllib.parse.unquote(handle), safe="@._-")
        return f"https://www.youtube.com/{handle}/videos"
    cid = entry.get("id") or ""
    return f"https://www.youtube.com/channel/{cid}/videos"


def list_channel_videos(client: yt_client.YTClient, entry: dict, max_videos: int) -> list[str]:
    html = client.request(channel_url(entry))
    ids = list(dict.fromkeys(CONTENT_ID_RE.findall(html)))
    return ids[:max_videos]


def check_video(video_id: str) -> dict:
    client = yt_client.thread_client()
    out = {"video_id": video_id, "disclosure": None, "error": None}
    for attempt in range(2):
        try:
            info = client.next_info(video_id)
            if info.get("disclosure") is None:
                alt = client.watch_html_info(video_id)
                if alt:
                    info["disclosure"] = alt.get("disclosure")
            out.update(info)
            break
        except Exception as exc:  # noqa: BLE001
            out["error"] = str(exc)
            time.sleep(1.2 + attempt)
    time.sleep(0.05)
    return out


def protected_keys(manifest: dict) -> set:
    """Chaînes autorisées ou pédagogiques : à ne jamais ajouter à la liste IA."""
    keys = set()
    groups = [(manifest.get("allow") or {}).get("channels", []), (manifest.get("education") or {}).get("channels", [])]
    for group in groups:
        for e in group:
            if isinstance(e, str):
                keys.add(e.lower())
            elif isinstance(e, dict):
                for field in ("id", "handle", "name"):
                    if e.get(field):
                        keys.add(str(e[field]).lower())
    return keys


def is_protected(keys: set, entry: dict) -> bool:
    for field in ("id", "handle", "name"):
        v = entry.get(field)
        if v and str(v).lower() in keys:
            return True
    return False


def load_entries(source: str, candidates_path: str, manifest_path: str, min_search_labeled: int) -> list[dict]:
    with open(manifest_path, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)
    protected = protected_keys(manifest)
    entries = []
    seen = set()
    for e in manifest.get("channels", []):
        if isinstance(e, str):
            e = {"id": e}
        if not isinstance(e, dict) or (not e.get("id") and not e.get("handle")):
            continue
        key = e.get("id") or e.get("handle")
        if key in seen:
            continue
        seen.add(key)
        entries.append(dict(e, origin="manifest"))
    if source == "candidates":
        try:
            with open(candidates_path, "r", encoding="utf-8") as fh:
                cand = json.load(fh)
        except OSError:
            cand = {}
        for c in cand.get("channels", []):
            if c.get("labeled", 0) < min_search_labeled:
                continue
            if is_protected(protected, c):
                continue
            key = c.get("id") or c.get("handle")
            if not key or key in seen:
                continue
            seen.add(key)
            entries.append({
                "id": c.get("id", ""),
                "handle": c.get("handle", ""),
                "name": c.get("name", ""),
                "search_labeled": c.get("labeled", 0),
                "search_total": c.get("total", 0),
                "origin": "candidates",
            })
    return manifest, entries


def main() -> int:
    ap = argparse.ArgumentParser(description="Vérification des chaînes IA via leurs vidéos")
    ap.add_argument("--source", choices=["manifest", "candidates", "both"], default="manifest")
    ap.add_argument("--manifest", default="filters/manifest.json")
    ap.add_argument("--candidates", default="tools/out/candidates.json")
    ap.add_argument("--min-search-labeled", type=int, default=1)
    ap.add_argument("--max-videos", type=int, default=10)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--min-verified", type=int, default=2)
    ap.add_argument("--min-ratio", type=float, default=0.5)
    ap.add_argument("--out", default="tools/out/channel_verify.json")
    ap.add_argument("--write-manifest", action="store_true")
    ap.add_argument("--prune", action="store_true", help="retire du manifeste les chaînes non vérifiées")
    args = ap.parse_args()

    manifest, entries = load_entries(
        "manifest" if args.source == "manifest" else "candidates",
        args.candidates, args.manifest, args.min_search_labeled,
    )
    if args.source == "both":
        manifest, extra = load_entries("candidates", args.candidates, args.manifest, args.min_search_labeled)
        seen = {e.get("id") or e.get("handle") for e in entries}
        for e in extra:
            k = e.get("id") or e.get("handle")
            if k not in seen:
                seen.add(k)
                entries.append(e)

    client = yt_client.YTClient()
    jobs: list[tuple[dict, list[str]]] = []
    for i, entry in enumerate(entries, 1):
        try:
            vids = list_channel_videos(client, entry, args.max_videos)
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] {entry.get('handle') or entry.get('id')} : {exc}", file=sys.stderr)
            vids = []
        entry["videos_found"] = len(vids)
        jobs.append((entry, vids))
        if i % 10 == 0:
            print(f"[info] pages chaînes {i}/{len(entries)}")
        time.sleep(0.15)

    video_ids = []
    seen_v = set()
    for _, vids in jobs:
        for v in vids:
            if v not in seen_v:
                seen_v.add(v)
                video_ids.append(v)
    print(f"[info] {len(entries)} chaînes | {len(video_ids)} vidéos à vérifier")
    results: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(check_video, v): v for v in video_ids}
        for i, fut in enumerate(concurrent.futures.as_completed(futures), 1):
            v = futures[fut]
            try:
                results[v] = fut.result()
            except Exception as exc:  # noqa: BLE001
                results[v] = {"video_id": v, "disclosure": None, "error": str(exc)}
            if i % 50 == 0:
                print(f"[info] vidéos {i}/{len(video_ids)}")

    report = []
    for entry, vids in jobs:
        labeled = 0
        unknown = 0
        for v in vids:
            r = results.get(v) or {}
            if r.get("disclosure") is True:
                labeled += 1
            elif r.get("disclosure") is None:
                unknown += 1
        checked = len(vids) - unknown
        ratio = (labeled / checked) if checked else 0.0
        verified = labeled >= args.min_verified and ratio >= args.min_ratio
        item = dict(entry)
        item.update({
            "labeled": labeled,
            "unlabeled": checked - labeled,
            "unknown": unknown,
            "checked": len(vids),
            "ratio": round(ratio, 3),
            "verified": verified,
        })
        report.append(item)

    report.sort(key=lambda c: (not c["verified"], -c["ratio"], -c["labeled"], (c.get("name") or "").lower()))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump({"generated_at": dt.datetime.now().isoformat(timespec="seconds"), "channels": report, "videos": list(results.values())}, fh, ensure_ascii=False, indent=2)

    verified = [c for c in report if c["verified"]]
    print(f"[ok] {len(verified)}/{len(report)} chaînes vérifiées")
    for c in report[:40]:
        mark = "OK " if c["verified"] else "-- "
        print(f"  {mark}{c['labeled']:>2}/{c['checked']:<2} ({c['ratio']*100:5.1f}%) {str(c.get('name') or '')[:34]:<34} {c.get('handle') or c.get('id')}")

    if args.write_manifest:
        by_key = {}
        for e in manifest.get("channels", []):
            if isinstance(e, str):
                by_key[e] = {"id": e}
            elif isinstance(e, dict):
                by_key[e.get("id") or e.get("handle")] = dict(e)
        protected = protected_keys(manifest)
        today = dt.date.today().isoformat()
        added = updated = removed = 0
        for c in report:
            key = c.get("id") or c.get("handle")
            if not key or is_protected(protected, c):
                continue
            if not c["verified"]:
                continue
            entry = by_key.get(key) or {}
            prior = entry.get("reason", "")
            entry.update({
                "id": c.get("id") or entry.get("id") or "",
                "handle": c.get("handle") or entry.get("handle") or "",
                "name": " ".join(str(c.get("name") or entry.get("name") or "").split()),
                "reason": f"Label IA YouTube ({c['labeled']}/{c['checked']} vidéos récentes)",
                "added": entry.get("added") or today,
            })
            if not entry["id"]:
                entry.pop("id", None)
            if not entry["handle"]:
                entry.pop("handle", None)
            if not entry["name"]:
                entry.pop("name", None)
            if key not in by_key:
                added += 1
            elif prior != entry["reason"]:
                updated += 1
            by_key[key] = entry
        if args.prune:
            verified_keys = {c.get("id") or c.get("handle") for c in report if c["verified"]}
            for key in list(by_key.keys()):
                if key not in verified_keys:
                    del by_key[key]
                    removed += 1
        manifest["channels"] = sorted(by_key.values(), key=lambda e: ((e.get("name") or e.get("id") or e.get("handle") or "").lower()))
        manifest["updated"] = today
        stamp = dt.datetime.now().strftime("%H%M%S")
        manifest["version"] = f"{dt.date.today().strftime('%Y.%m.%d')}.{stamp}"
        with open(args.manifest, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        print(f"[ok] manifeste : {len(manifest['channels'])} chaînes | +{added} ajoutées, {updated} mises à jour, {removed} retirées | version {manifest['version']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
