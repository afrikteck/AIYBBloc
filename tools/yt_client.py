#!/usr/bin/env python3
"""Client YouTube minimal pour AIYBBloc (InnerTube + cookies Netscape).

Sert uniquement aux outils de développement : recherche YouTube, lecture du
label IA officiel et des métadonnées d'une vidéo. Les cookies restent locaux
et ne sont jamais copiés dans le dépôt. Chemin fourni par la variable
d'environnement YT_COOKIES, sinon ~/.config/aiybbloc/cookies.txt.
"""
from __future__ import annotations

import http.cookiejar
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request

COOKIES_PATH = os.environ.get(
    "YT_COOKIES", os.path.expanduser("~/.config/aiybbloc/cookies.txt")
)
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0"
)
ACCEPT_LANGUAGE = "fr-FR,fr;q=0.9,en;q=0.7"
SUPPORT_ARTICLE = "15447836"
AUTODUB_ARTICLE = "15569972"


def parse_video_id(value: str) -> str | None:
    if not value:
        return None
    value = value.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", value):
        return value
    for pat in (
        r"[?&]v=([A-Za-z0-9_-]{11})",
        r"/(?:shorts|embed|live|v)/([A-Za-z0-9_-]{11})",
        r"youtu\.be/([A-Za-z0-9_-]{11})",
    ):
        m = re.search(pat, value)
        if m:
            return m.group(1)
    return None


def _join_runs(node) -> str:
    if not isinstance(node, dict):
        return ""
    if isinstance(node.get("simpleText"), str):
        return node["simpleText"]
    runs = node.get("runs")
    if isinstance(runs, list):
        return "".join(r.get("text", "") for r in runs if isinstance(r, dict))
    if isinstance(node.get("content"), str):
        return node["content"]
    return ""


def _collect_structured(node, found, counter, depth=0):
    if counter[0] > 25000 or depth > 60:
        return
    if isinstance(node, dict):
        for k, v in node.items():
            counter[0] += 1
            if counter[0] > 25000:
                return
            if k == "secondaryResults":
                continue
            if k == "structuredDescriptionContentRenderer":
                found.append(v)
                continue
            if isinstance(v, (dict, list)):
                _collect_structured(v, found, counter, depth + 1)
    elif isinstance(node, list):
        for v in node:
            if counter[0] > 25000:
                return
            if isinstance(v, (dict, list)):
                _collect_structured(v, found, counter, depth + 1)


def _find_meta(node, out, counter, depth=0):
    if counter[0] > 25000 or depth > 40:
        return
    if isinstance(node, dict):
        counter[0] += 1
        if counter[0] > 25000:
            return
        primary = node.get("videoPrimaryInfoRenderer")
        if primary and not out["title"]:
            out["title"] = _join_runs(primary.get("title"))[:240]
        secondary = node.get("videoSecondaryInfoRenderer")
        if secondary and not out["channel_id"]:
            owner = (secondary.get("owner") or {}).get("videoOwnerRenderer") or {}
            out["channel_name"] = _join_runs(owner.get("title"))[:160]
            be = (owner.get("navigationEndpoint") or {}).get("browseEndpoint") or {}
            out["channel_id"] = be.get("browseId") or ""
            canon = be.get("canonicalBaseUrl") or ""
            m = re.search(r"/@([^/?#]+)", canon)
            if m:
                out["handle"] = "@" + m.group(1).lower()
        for k, v in node.items():
            if k == "secondaryResults":
                continue
            if isinstance(v, (dict, list)):
                _find_meta(v, out, counter, depth + 1)
    elif isinstance(node, list):
        for v in node:
            if isinstance(v, (dict, list)):
                _find_meta(v, out, counter, depth + 1)


def _collect_label_nodes(node, found, counter, depth=0):
    if counter[0] > 25000 or depth > 60:
        return
    if isinstance(node, dict):
        for k, v in node.items():
            counter[0] += 1
            if counter[0] > 25000:
                return
            if k == "secondaryResults":
                continue
            if k == "howThisWasMadeSectionViewModel":
                if isinstance(v, dict):
                    found.append(v)
                continue
            if k == "listItemViewModel" and isinstance(v, dict) and v.get("trailingLabel"):
                found.append(v["trailingLabel"])
                continue
            if isinstance(v, (dict, list)):
                _collect_label_nodes(v, found, counter, depth + 1)
    elif isinstance(node, list):
        for v in node:
            if counter[0] > 25000:
                return
            if isinstance(v, (dict, list)):
                _collect_label_nodes(v, found, counter, depth + 1)


def _label_node_has_disclosure(node) -> bool:
    text = json.dumps(node, ensure_ascii=False)
    if SUPPORT_ARTICLE in text:
        return True
    if AUTODUB_ARTICLE in text:
        return False
    lowered = text.lower()
    phrases = (
        "Altered or synthetic content",
        "Sound or visuals were significantly edited or digitally generated",
        "Des sons ou des images ont été modifiés ou entièrement générés",
    )
    return any(p.lower() in lowered for p in phrases)


def parse_next(data: dict) -> dict:
    counter = [0]
    found: list = []
    _collect_structured(data, found, counter)
    disclosure = None
    if found:
        label_nodes: list = []
        for subtree in found:
            _collect_label_nodes(subtree, label_nodes, [0])
        disclosure = any(_label_node_has_disclosure(n) for n in label_nodes)
    meta = {"title": "", "channel_id": "", "handle": "", "channel_name": ""}
    _find_meta(data, meta, [0])
    return {"disclosure": disclosure, **meta}


class YTClient:
    def __init__(self, cookies_path: str = COOKIES_PATH, locale: str = "fr", gl: str = "FR"):
        self.locale = locale
        self.gl = gl
        self.key = "AIzaSyAO_FJ2"
        self.client_version = "2.20261222.00.00"
        self.visitor = ""
        self._local = threading.local()
        self._bootstrap()

    # -- HTTP -----------------------------------------------------------
    def _opener(self):
        op = getattr(self._local, "opener", None)
        if op is None:
            cj = http.cookiejar.MozillaCookieJar(COOKIES_PATH)
            if os.path.exists(COOKIES_PATH):
                cj.load(ignore_discard=True, ignore_expires=True)
            op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
            self._local.opener = op
        return op

    def _headers(self, extra=None):
        h = {
            "User-Agent": USER_AGENT,
            "Accept-Language": ACCEPT_LANGUAGE,
            "Origin": "https://www.youtube.com",
            "Referer": "https://www.youtube.com/",
        }
        if extra:
            h.update(extra)
        return h

    def request(self, url, data=None, headers=None, timeout=30):
        req = urllib.request.Request(url, data=data, headers=self._headers(headers))
        with self._opener().open(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", "replace")

    def _bootstrap(self):
        try:
            html = self.request("https://www.youtube.com/")
            m = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', html)
            if m:
                self.key = m.group(1)
            m = re.search(r'"INNERTUBE_CLIENT_VERSION":"([^"]+)"', html)
            if m:
                self.client_version = m.group(1)
            m = re.search(r'"VISITOR_DATA":"([^"]+)"', html)
            if m:
                self.visitor = m.group(1)
        except Exception:
            pass

    def context(self):
        client = {
            "clientName": "WEB",
            "clientVersion": self.client_version,
            "hl": self.locale,
            "gl": self.gl,
        }
        if self.visitor:
            client["visitorData"] = self.visitor
        return {"client": client}

    def post(self, endpoint: str, body: dict) -> dict:
        url = f"https://www.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false&key={urllib.parse.quote(self.key)}"
        raw = self.request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "X-Youtube-Client-Name": "1",
                "X-Youtube-Client-Version": self.client_version,
            },
        )
        return json.loads(raw)

    # -- API ------------------------------------------------------------
    def search(self, query: str, limit: int = 20) -> list[dict]:
        data = self.post("search", {"context": self.context(), "query": query})
        items: list[dict] = []

        def walk(node):
            if len(items) >= limit:
                return
            if isinstance(node, dict):
                vr = node.get("videoRenderer")
                if isinstance(vr, dict):
                    items.append(self._video_from_renderer(vr))
                for v in node.values():
                    if len(items) >= limit:
                        return
                    if isinstance(v, (dict, list)):
                        walk(v)
            elif isinstance(node, list):
                for v in node:
                    if len(items) >= limit:
                        return
                    if isinstance(v, (dict, list)):
                        walk(v)

        walk(data)
        return [x for x in items if x.get("video_id")][:limit]

    @staticmethod
    def _video_from_renderer(vr: dict) -> dict:
        vid = vr.get("videoId") or ""
        title = _join_runs(vr.get("title")) or ""
        owner = (vr.get("ownerText") or {}).get("runs") or [{}]
        first = owner[0] if owner else {}
        be = (first.get("navigationEndpoint") or {}).get("browseEndpoint") or {}
        canon = be.get("canonicalBaseUrl") or ""
        m = re.search(r"/@([^/?#]+)", canon)
        return {
            "video_id": vid,
            "title": title,
            "channel_id": be.get("browseId") or "",
            "handle": ("@" + m.group(1).lower()) if m else "",
            "channel_name": first.get("text") or "",
        }

    def next_info(self, video_id: str) -> dict:
        data = self.post("next", {"context": self.context(), "videoId": video_id})
        return parse_next(data)

    def watch_html_info(self, video_id: str) -> dict | None:
        html = self.request(f"https://www.youtube.com/watch?v={urllib.parse.quote(video_id)}")
        m = re.search(r"var ytInitialData = (\{)", html)
        if not m:
            return None
        start = m.start(1)
        depth = 0
        in_str = False
        esc = False
        end = None
        for i in range(start, len(html)):
            ch = html[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end = i + 1
                    break
        if not end:
            return None
        try:
            return parse_next(json.loads(html[start:end]))
        except Exception:
            return None


_clients = threading.local()


def thread_client() -> YTClient:
    c = getattr(_clients, "client", None)
    if c is None:
        c = YTClient()
        _clients.client = c
    return c


if __name__ == "__main__":
    import sys

    c = YTClient()
    if len(sys.argv) > 1 and sys.argv[1] == "search":
        for it in c.search(" ".join(sys.argv[2:]) or "ai generated music"):
            print(f"{it['video_id']} | {it['channel_id']} | {it['handle']} | {it['title'][:80]}")
    elif len(sys.argv) > 1:
        vid = parse_video_id(sys.argv[1])
        print(json.dumps(c.next_info(vid), ensure_ascii=False, indent=2))
    else:
        print("usage: yt_client.py search <requete> | <videoId|url>")
