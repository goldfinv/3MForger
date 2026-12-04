#!/usr/bin/env python3
"""Serve HueForge 3MF Workbench locally so the browser can install its PWA."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import os, threading, time, webbrowser

ROOT = Path(__file__).resolve().parent
PORT = 8765
os.chdir(ROOT)
url = f"http://127.0.0.1:{PORT}/index.html"

def open_tab():
    time.sleep(0.8)
    webbrowser.open_new_tab(url)

if __name__ == '__main__':
    threading.Thread(target=open_tab, daemon=True).start()
    print(f"HueForge 3MF Workbench running at {url}")
    print("Keep this window open while using the app. Press Ctrl+C to stop.")
    try:
        ThreadingHTTPServer(("127.0.0.1", PORT), SimpleHTTPRequestHandler).serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
