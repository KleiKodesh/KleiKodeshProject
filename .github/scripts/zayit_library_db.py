"""Zayit's library (seforim.db) of one SeforimLibrary release, as Zayit installs it.

    python zayit_library_db.py <tag> <out seforim.db>

Streams the release's seforim_bundle.tar.zst parts (kdroidFilter/SeforimLibrary) through zstd and tar and writes
only seforim.db: nothing else of the bundle touches the disk. Pardes's semantic packs are built on these line ids,
so a search with a pack of release <tag> needs this very library (another build, e.g. Otzaria's, has other ids).
GH_TOKEN (optional) lifts the API rate limit for the file list.
"""
import http.client
import json
import os
import shutil
import sys
import tarfile
import time
import urllib.error
import urllib.request

import zstandard

REPO = "kdroidFilter/SeforimLibrary"
PART = "seforim_bundle.tar.zst.part"


class Permanent(Exception):
    """A failure that trying again does not mend."""


def get(url, start=0):
    req = urllib.request.Request(url, headers={"User-Agent": "KitveiHakodesh-ci"})
    token = os.environ.get("GH_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", "Bearer " + token)
    if start:
        req.add_header("Range", f"bytes={start}-")
    r = urllib.request.urlopen(req, timeout=120)
    if start and r.status != 206:
        r.close()
        raise Permanent(f"{url}: no range support (HTTP {r.status})")
    return r


class Parts:
    """The parts read one after the other as one file (read only). Each part is read to its full size: a dropped
    connection is resumed where it stopped (HTTP range), up to TRIES times, then fails naming the part."""

    TRIES = 5

    def __init__(self, assets):
        self.assets = list(assets)
        self.cur = None
        self.name = ""
        self.url = ""
        self.size = 0
        self.got = 0
        self.tries = 0

    def _open(self):
        for attempt in range(self.TRIES):
            try:
                self.cur = get(self.url, self.got)
                return
            except urllib.error.HTTPError as e:
                if 400 <= e.code < 500 and e.code not in (408, 429):
                    raise Permanent(f"{self.name}: HTTP {e.code}") from e
                print(f"{self.name}: {e} (try {attempt + 1} of {self.TRIES})", flush=True)
            except (OSError, http.client.HTTPException) as e:
                print(f"{self.name}: {e} (try {attempt + 1} of {self.TRIES})", flush=True)
            if attempt + 1 < self.TRIES:
                time.sleep(5 * (attempt + 1))
        raise OSError(f"{self.name}: not downloaded after {self.TRIES} tries ({self.got} of {self.size} bytes)")

    def read(self, n=-1):
        while True:
            if self.cur is None:
                if self.got < self.size:
                    self._open()
                elif not self.assets:
                    return b""
                else:
                    a = self.assets.pop(0)
                    self.name, self.url, self.size, self.got, self.tries = a["name"], a["browser_download_url"], a["size"], 0, 0
                    print("part", self.name, flush=True)
                    self._open()
            try:
                data = self.cur.read(n if n and n > 0 else 1 << 20)
            except (OSError, http.client.HTTPException) as e:
                data = b""
                print(f"{self.name}: {e} at {self.got} of {self.size} bytes", flush=True)
            if data:
                self.got += len(data)
                if self.got > self.size:
                    raise OSError(f"{self.name}: more than its {self.size} bytes")
                return data
            self.cur.close()
            self.cur = None
            if self.got < self.size:
                self.tries += 1
                if self.tries > self.TRIES:
                    raise OSError(f"{self.name}: cut off at {self.got} of {self.size} bytes, {self.TRIES} times")
                print(f"{self.name}: cut off at {self.got} of {self.size} bytes, resuming", flush=True)


def main():
    tag, out = sys.argv[1], sys.argv[2]
    for attempt in range(Parts.TRIES):
        try:
            with get(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}") as r:
                release = json.load(r)
            break
        except urllib.error.HTTPError as e:
            if (400 <= e.code < 500 and e.code not in (408, 429)) or attempt + 1 == Parts.TRIES:
                raise
            print(f"release list: {e} (try {attempt + 1} of {Parts.TRIES})", flush=True)
        except (OSError, http.client.HTTPException) as e:
            if attempt + 1 == Parts.TRIES:
                raise
            print(f"release list: {e} (try {attempt + 1} of {Parts.TRIES})", flush=True)
        time.sleep(5 * (attempt + 1))
    parts = sorted((a for a in release["assets"] if a["name"].startswith(PART)), key=lambda a: a["name"])
    if not parts:
        sys.exit(f"{REPO} {tag}: no {PART}* files")
    print(f"{REPO} {tag}: {len(parts)} parts, {sum(a['size'] for a in parts) / 2**30:.2f} GB", flush=True)
    stream = zstandard.ZstdDecompressor().stream_reader(Parts(parts), read_size=1 << 20,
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
