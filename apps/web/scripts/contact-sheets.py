#!/usr/bin/env python3
"""Contact sheets for the UI v2 screenshots (PIL).

    python3 apps/web/scripts/contact-sheets.py docs/screenshots/v2

Reads <root>/web/index.json (written by shoot-screens.mjs) and <root>/mobile/*.png, and writes
<root>/sheets/<area>.png: labelled tiles in a 4-column grid, each sheet under 8000 px on both
sides. An area that would be taller is split into <area>-1.png, <area>-2.png, ...
Web tiles show the top 1440x900 of each screen (the first viewport); the full page is in web/<area>/.
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

MAX = 7990
BG = (11, 14, 17)
FG = (232, 236, 239)
MUTED = (139, 150, 160)
FONT_PATHS = [
    "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
FONT_PATHS_REG = [
    "/usr/share/fonts/opentype/inter/Inter-Regular.otf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def font(paths, size):
    for p in paths:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def fit(draw, text, f, width):
    if draw.textlength(text, font=f) <= width:
        return text
    while text and draw.textlength(text + "…", font=f) > width:
        text = text[:-1]
    return text + "…"


def sheet(title, tiles, out, cols, tile_w, aspect):
    """tiles: [(path, line1, line2)]; aspect = tile height / width of the image area."""
    pad, gap, label_h, head_h = 40, 28, 64, 110
    img_h = int(tile_w * aspect)
    cell_h = img_h + label_h
    width = pad * 2 + cols * tile_w + (cols - 1) * gap
    rows_per = max(1, (MAX - head_h - pad * 2 + gap) // (cell_h + gap))
    per_sheet = rows_per * cols
    chunks = [tiles[i : i + per_sheet] for i in range(0, len(tiles), per_sheet)] or [[]]
    h1, h2, h3 = font(FONT_PATHS, 44), font(FONT_PATHS, 22), font(FONT_PATHS_REG, 19)
    written = []
    for n, chunk in enumerate(chunks, 1):
        rows = (len(chunk) + cols - 1) // cols
        height = head_h + pad * 2 + rows * cell_h + max(0, rows - 1) * gap
        canvas = Image.new("RGB", (width, height), BG)
        d = ImageDraw.Draw(canvas)
        suffix = f" ({n}/{len(chunks)})" if len(chunks) > 1 else ""
        d.text((pad, pad), f"{title}{suffix}", font=h1, fill=FG)
        d.text((pad, pad + 56), f"{len(tiles)} screens · WatchMAN UI v2 · mock data", font=h3, fill=MUTED)
        for i, (path, line1, line2) in enumerate(chunk):
            r, c = divmod(i, cols)
            x = pad + c * (tile_w + gap)
            y = head_h + pad + r * (cell_h + gap)
            with Image.open(path) as im:
                im = im.convert("RGB")
                crop_h = min(im.height, int(im.width * aspect))
                thumb = im.crop((0, 0, im.width, crop_h)).resize((tile_w, int(tile_w * crop_h / im.width)), Image.LANCZOS)
            canvas.paste(thumb, (x, y))
            d.rectangle((x, y, x + tile_w - 1, y + img_h - 1), outline=(38, 44, 51), width=2)
            d.text((x, y + img_h + 10), fit(d, line1, h2, tile_w), font=h2, fill=FG)
            d.text((x, y + img_h + 38), fit(d, line2, h3, tile_w), font=h3, fill=MUTED)
        name = out if len(chunks) == 1 else out.with_name(f"{out.stem}-{n}{out.suffix}")
        canvas.save(name, optimize=True)
        assert canvas.width < 8000 and canvas.height < 8000, name
        written.append((name, canvas.size))
    return written


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/screenshots/v2")
    out = root / "sheets"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.png"):
        old.unlink()
    index = json.loads((root / "web" / "index.json").read_text())
    areas = {}
    for s in index["shots"]:
        areas.setdefault(s["area"], []).append(s)
    titles = {"auth-shared": "Sign-in, account & public pages", "monitor": "Monitor", "configure": "Configure", "org": "Organisation", "admin": "Platform admin", "dealer-tech": "Dealer & technician"}
    for area, shots in areas.items():
        shots.sort(key=lambda s: s["n"])
        tiles = [(root / "web" / s["file"], f"{s['n']} · {s['title']}", s["route"]) for s in shots]
        for name, size in sheet(f"Web · {titles.get(area, area)}", tiles, out / f"{area}.png", 4, 720, 900 / 1440):
            print(name, size)
    variants = sorted((root / "web" / "variants").glob("*.png"))
    if variants:
        tiles = []
        for p in variants:
            stem = p.stem
            kind = stem.rsplit("-", 1)[-1]
            label = {"light": "light theme", "ta": "Tamil", "390": "390 px", "logistics": "Kaveri Logistics tenant"}.get(kind, kind)
            tiles.append((p, stem.rsplit("-", 1)[0], label))
        phone = [t for t in tiles if t[2] == "390 px"]
        desk = [t for t in tiles if t[2] != "390 px"]
        for name, size in sheet("Web · light, Tamil and logistics-tenant variants", desk, out / "variants.png", 4, 720, 900 / 1440):
            print(name, size)
        for name, size in sheet("Web · 390 px phone width", phone, out / "variants-390.png", 4, 360, 844 / 390):
            print(name, size)
    mobile = sorted((root / "mobile").glob("*.png"))
    if mobile:
        tiles = [(p, p.stem.split("-", 1)[0], p.stem.split("-", 1)[1].replace("-", " ")) for p in mobile]
        for name, size in sheet("Mobile app (Expo) · 390x844", tiles, out / "mobile.png", 4, 390, 844 / 390):
            print(name, size)


if __name__ == "__main__":
    main()
