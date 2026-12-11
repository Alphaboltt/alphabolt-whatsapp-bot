#!/usr/bin/env python3
"""Remove the background from an image with rembg (u2netp model).

Free, offline, no API key. The u2netp model (~5MB) is used instead of the
default bria-rmbg (~1GB), which OOMs on this VM. Model is cached under
~/.rembg/models/u2netp/ after the first run.

Usage: rembg_remove.py <input-image> <output-png>
"""
import glob
import os
import sys

# rembg was installed with `pip install --user`, and the bot runs as root
# where the user site-packages dir is not on sys.path by default.
for candidate in glob.glob(os.path.expanduser("~/.local/lib/python3.*/site-packages")):
    if os.path.isdir(os.path.join(candidate, "rembg")):
        sys.path.insert(0, candidate)
        break

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("ORT_NUM_THREADS", "1")


def main():
    if len(sys.argv) != 3:
        print("usage: rembg_remove.py <input> <output>", file=sys.stderr)
        return 2
    from rembg import new_session, remove
    from PIL import Image

    inp, outp = sys.argv[1], sys.argv[2]
    session = new_session("u2netp")
    img = Image.open(inp).convert("RGB")
    result = remove(img, session=session)
    result.save(outp)
    print(f"OK {result.mode} {result.size[0]}x{result.size[1]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
