#!/usr/bin/env python3
"""Compatibility launcher for the loopback-only dashboard."""
import os
from pathlib import Path

if __name__ == "__main__":
    os.environ.setdefault("PORT", "8080")
    os.execvp("node", ["node", str(Path(__file__).resolve().parent / "scripts" / "dev-server.mjs")])
