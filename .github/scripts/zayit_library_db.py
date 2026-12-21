"""Zayit's library (seforim.db) of one SeforimLibrary release, as Zayit installs it.

    python zayit_library_db.py <tag> <out seforim.db>

Streams the release's seforim_bundle.tar.zst parts (kdroidFilter/SeforimLibrary) through zstd and tar and writes
only seforim.db: nothing else of the bundle touches the disk. Pardes's semantic packs are built on these line ids,
so a search with a pack of release <tag> needs this very library (another build, e.g. Otzaria's, has other ids).
GH_TOKEN (optional) lifts the API rate limit for the file list.
"""
import json
import os
import shutil
import sys
import tarfile
import urllib.request

import zstandard

REPO = "kdroidFilter/SeforimLibrary"
PART = "seforim_bundle.tar.zst.part"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "KitveiHakodesh-ci"})
    token = os.environ.get("GH_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", "Bearer " + token)
    return urllib.request.urlopen(req, timeout=120)


class Parts:
    """The parts read one after the other as one file (read only)."""

    def __init__(self, urls):
        self.urls = list(urls)
        self.cur = None

    def read(self, n=-1):
        while True:
            if self.cur is None:
                if not self.urls:
                    return b""
                url = self.urls.pop(0)
                print("part", url.rsplit("/", 1)[-1], flush=True)
                self.cur = get(url)
            data = self.cur.read(n if n and n > 0 else 1 << 20)
            if data:
                return data
            self.cur.close()
            self.cur = None


def main():
    tag, out = sys.argv[1], sys.argv[2]
    with get(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}") as r:
        release = json.load(r)
    parts = sorted((a for a in release["assets"] if a["name"].startswith(PART)), key=lambda a: a["name"])
    if not parts:
        sys.exit(f"{REPO} {tag}: no {PART}* files")
    print(f"{REPO} {tag}: {len(parts)} parts, {sum(a['size'] for a in parts) / 2**30:.2f} GB", flush=True)
    stream = zstandard.ZstdDecompressor().stream_reader(Parts(a["browser_download_url"] for a in parts), read_size=1 << 20,
                                                            read_across_frames=True)
    with tarfile.open(fileobj=stream, mode="r|") as tar:
        for member in tar:
            if member.isfile() and os.path.basename(member.name) == "seforim.db":
                os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
                with tar.extractfile(member) as src, open(out, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 22)
                print(f"{member.name} -> {out}: {os.path.getsize(out) / 2**30:.2f} GB", flush=True)
                return
    sys.exit(f"{REPO} {tag}: no seforim.db in the bundle")


if __name__ == "__main__":
    main()
