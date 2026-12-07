#!/usr/bin/env python3
"""
Pack a 4x2 generated pose grid image into a standard Codex-compatible
8x9 (1536x1872, 192x208 cells) transparent spritesheet + pet.json for AGY Pet.

Requires Pillow (PIL) for high-quality resampling and alpha chroma-keying.
"""

import argparse
import collections
import json
import math
import os
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    print("Pillow is required: python3 -m pip install pillow", file=sys.stderr)
    sys.exit(1)

CELL_W = 192
CELL_H = 208
COLS = 8
ROWS = 9


def remove_background(im: Image.Image, tolerance: int = 38) -> Image.Image:
    """Flood-fill background removal from all 4 corners so internal character colors stay intact."""
    rgba = im.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    # Sample average corner color
    corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
    bg_r = sum(c[0] for c in corners) // 4
    bg_g = sum(c[1] for c in corners) // 4
    bg_b = sum(c[2] for c in corners) // 4

    def dist(c):
        return max(abs(c[0] - bg_r), abs(c[1] - bg_g), abs(c[2] - bg_b))

    visited = bytearray(w * h)
    q = collections.deque()
    for sx, sy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        if dist(px[sx, sy]) <= tolerance:
            visited[sy * w + sx] = 1
            q.append((sx, sy))

    while q:
        x, y = q.popleft()
        px[x, y] = (0, 0, 0, 0)
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx] and dist(px[nx, ny]) <= tolerance:
                    visited[idx] = 1
                    q.append((nx, ny))

    return rgba


def fit_to_cell(sprite: Image.Image, dy: int = 0, dx: int = 0, scale: float = 1.0, flip_x: bool = False) -> Image.Image:
    bbox = sprite.getbbox()
    cell = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
    if not bbox:
        return cell
    cropped = sprite.crop(bbox)
    if flip_x:
        cropped = cropped.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    max_w = int((CELL_W - 24) * scale)
    max_h = int((CELL_H - 26) * scale)
    ratio = min(max_w / max(1, cropped.width), max_h / max(1, cropped.height))
    nw = max(1, int(cropped.width * ratio))
    nh = max(1, int(cropped.height * ratio))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    px_x = (CELL_W - nw) // 2 + dx
    px_y = max(0, CELL_H - nh - 12 + dy)
    cell.alpha_composite(resized, (px_x, px_y))
    return cell


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="Input 4x2 pose grid image")
    parser.add_argument("--id", required=True, help="Kebab-case pet id")
    parser.add_argument("--name", required=True, help="Display name")
    parser.add_argument("--desc", default="Custom hatched Antigravity companion")
    parser.add_argument("--out-dir", required=True, help="Output pet directory")
    parser.add_argument("--tolerance", type=int, default=40)
    args = parser.parse_args()

    src = Image.open(args.input).convert("RGBA")
    gw = src.width // 4
    gh = src.height // 2

    poses = []
    for r in range(2):
        for c in range(4):
            tile = src.crop((c * gw, r * gh, (c + 1) * gw, (r + 1) * gh))
            poses.append(remove_background(tile, args.tolerance))

    # poses: 0=idle, 1=walk, 2=waving, 3=jumping, 4=working, 5=review, 6=waiting, 7=failed
    sheet = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))

    def paste_row(row_idx: int, frames: list[Image.Image]) -> None:
        for col_idx, frame in enumerate(frames[:COLS]):
            sheet.alpha_composite(frame, (col_idx * CELL_W, row_idx * CELL_H))

    # Row 0: idle (6 gentle breathing frames)
    paste_row(0, [fit_to_cell(poses[0], dy=int(round(math.sin(i / 6 * math.tau) * 3))) for i in range(6)])
    # Row 1: walk-right (8 bouncy frames)
    paste_row(1, [fit_to_cell(poses[1], dy=-abs(int(round(math.sin(i / 4 * math.pi) * 8))), dx=(i % 2) * 2) for i in range(8)])
    # Row 2: walk-left (8 mirrored frames)
    paste_row(2, [fit_to_cell(poses[1], dy=-abs(int(round(math.sin(i / 4 * math.pi) * 8))), dx=-(i % 2) * 2, flip_x=True) for i in range(8)])
    # Row 3: waving (4 joyful sway frames)
    paste_row(3, [fit_to_cell(poses[2], dy=int(round(math.sin(i / 4 * math.tau) * 4)), dx=int(round(math.cos(i / 4 * math.tau) * 2))) for i in range(4)])
    # Row 4: jumping (5 arc frames)
    arc = [0, -14, -24, -14, 0]
    paste_row(4, [fit_to_cell(poses[3], dy=arc[i]) for i in range(5)])
    # Row 5: failed (8 jitter frames)
    paste_row(5, [fit_to_cell(poses[7], dx=(-4 if i % 2 == 0 else 4), dy=(2 if i % 4 < 2 else 0)) for i in range(8)])
    # Row 6: waiting / thinking (6 calm sway frames)
    paste_row(6, [fit_to_cell(poses[6], dy=int(round(math.sin(i / 6 * math.tau) * 2))) for i in range(6)])
    # Row 7: working (6 energetic typing frames)
    paste_row(7, [fit_to_cell(poses[4], dy=(-2 if i % 2 == 0 else 1)) for i in range(6)])
    # Row 8: review (6 curious lean frames)
    paste_row(8, [fit_to_cell(poses[5], dx=int(round(math.sin(i / 6 * math.tau) * 4))) for i in range(6)])

    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet_path = out_dir / "spritesheet.png"
    sheet.save(sheet_path, "PNG", optimize=True)

    manifest = {
        "id": args.id,
        "displayName": args.name,
        "description": args.desc,
        "spriteVersionNumber": 1,
        "spritesheetPath": "spritesheet.png",
        "gazeAnchor": {"x": 0.5, "y": 0.3},
    }
    (out_dir / "pet.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Hatched pet '{args.name}' -> {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
