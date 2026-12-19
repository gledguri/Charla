#!/usr/bin/env python3
"""Serve Charla locally:  python3 tools/serve.py   then open http://localhost:8000

Python's built-in `http.server` can't seek in videos (it ignores Range requests),
so this small server adds Range support. Standard library only.
Add --lan to reach it from your phone on the same Wi-Fi.
"""
import argparse
import http.server
import os
import re
import socket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):
        rng = self.headers.get("Range")
        path = self.translate_path(self.path)
        if not rng or os.path.isdir(path) or not os.path.exists(path):
            return super().send_head()
        m = re.match(r"bytes=(\d*)-(\d*)", rng)
        size = os.path.getsize(path)
        if not m:
            return super().send_head()
        start = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2) or 0))
        end = int(m.group(2)) if m.group(1) and m.group(2) else size - 1
        end = min(end, size - 1)
        if start > end:
            self.send_error(416)
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self._remaining = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_remaining", None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        try:
            while remaining > 0:
                chunk = source.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the browser stops reading when it seeks elsewhere
        finally:
            self._remaining = None

    def log_message(self, fmt, *args):
        if "206" not in (fmt % args):
            super().log_message(fmt, *args)


Handler.extensions_map.update({".webmanifest": "application/manifest+json", ".mp4": "video/mp4", ".mp3": "audio/mpeg"})

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--lan", action="store_true", help="listen on your network so a phone can open it")
    a = ap.parse_args()
    host = "0.0.0.0" if a.lan else "127.0.0.1"
    srv = http.server.ThreadingHTTPServer((host, a.port), Handler)
    print(f"Charla is running at http://localhost:{a.port}")
    if a.lan:
        try:
            ip = socket.gethostbyname(socket.gethostname())
            print(f"On your phone (same Wi-Fi): http://{ip}:{a.port}")
        except OSError:
            pass
    srv.serve_forever()
