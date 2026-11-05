"""Local dev server without caching (ES modules are otherwise cached by the browser).

Run: python3 scripts/serve.py [port]   then open http://127.0.0.1:8080
"""
import http.server
import os
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


os.chdir(os.path.join(os.path.dirname(__file__), ".."))
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
http.server.ThreadingHTTPServer(("127.0.0.1", port), NoCache).serve_forever()
