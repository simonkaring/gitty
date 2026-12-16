"""Check the draft desktop release before granting the build job write access."""
import json
from pathlib import Path
import sys
import tomllib

root = Path(__file__).resolve().parents[1]
tag = sys.argv[1]
for name in ("package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml"):
    text = (root / name).read_text(encoding="utf-8")
    version = tomllib.loads(text)["package"]["version"] if name.endswith(".toml") else json.loads(text)["version"]
    if tag != f"v{version}":
        sys.exit(f"Release tag must match {name} (expected v{version})")
