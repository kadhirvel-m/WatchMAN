"""Dependency-free PNG bar chart for the WhatsApp daily / weekly digest.

WhatsApp renders the image; the legend and numbers are repeated in the caption text (so the chart
needs only digits and short ASCII labels, drawn with a built-in 5x7 bitmap font). Pure Python:
``zlib`` + ``struct``; a 640x400 chart is ~6 KB.
"""

from __future__ import annotations

import struct
import zlib
from collections.abc import Sequence

# 5x7 glyphs, one string of 7 rows x 5 columns per character.
_FONT: dict[str, str] = {
    "0": "01110100011001110101110011000101110",
    "1": "00100011000010000100001000010001110",
    "2": "01110100010000100010001000100011111",
    "3": "11111000100010000010000011000101110",
    "4": "00010001100101010010111110001000010",
    "5": "11111100001111000001000011000101110",
    "6": "00110010001000011110100011000101110",
    "7": "11111000010001000100010000100001000",
    "8": "01110100011000101110100011000101110",
    "9": "01110100011000101111000010001001100",
    " ": "00000000000000000000000000000000000",
    "-": "00000000000000011111000000000000000",
    ":": "00000011000110000000011000110000000",
    "/": "00001000010001000100010001000010000",
    ".": "00000000000000000000000000110001100",
    "A": "01110100011000111111100011000110001",
    "B": "11110100011000111110100011000111110",
    "C": "01110100011000010000100001000101110",
    "D": "11100100101000110001100011001011100",
    "E": "11111100001000011110100001000011111",
    "F": "11111100001000011110100001000010000",
    "G": "01110100011000010111100011000101111",
    "H": "10001100011000111111100011000110001",
    "I": "01110001000010000100001000010001110",
    "J": "00111000100001000010000101001001100",
    "K": "10001100101010011000101001001010001",
    "L": "10000100001000010000100001000011111",
    "M": "10001110111010110101100011000110001",
    "N": "10001100011100110101100111000110001",
    "O": "01110100011000110001100011000101110",
    "P": "11110100011000111110100001000010000",
    "Q": "01110100011000110001101011001001101",
    "R": "11110100011000111110101001001010001",
    "S": "01111100001000001110000010000111110",
    "T": "11111001000010000100001000010000100",
    "U": "10001100011000110001100011000101110",
    "V": "10001100011000110001100010101000100",
    "W": "10001100011000110101101011010101010",
    "X": "10001100010101000100010101000110001",
    "Y": "10001100011000101010001000010000100",
    "Z": "11111000010001000100010001000011111",
}

RGB = tuple[int, int, int]
BG: RGB = (255, 255, 255)
AXIS: RGB = (120, 120, 120)
TEXT: RGB = (40, 40, 40)
BAR: RGB = (37, 99, 235)
HIGHLIGHT: RGB = (220, 38, 38)


class _Canvas:
    def __init__(self, w: int, h: int, bg: RGB = BG) -> None:
        self.w, self.h = w, h
        self.px = bytearray(bytes(bg) * (w * h))

    def rect(self, x0: int, y0: int, x1: int, y1: int, c: RGB) -> None:
        x0, x1 = max(0, min(x0, x1)), min(self.w, max(x0, x1))
        y0, y1 = max(0, min(y0, y1)), min(self.h, max(y0, y1))
        row = bytes(c) * (x1 - x0)
        for y in range(y0, y1):
            i = (y * self.w + x0) * 3
            self.px[i : i + len(row)] = row

    def text(self, x: int, y: int, s: str, c: RGB = TEXT, scale: int = 2) -> None:
        for ch in s.upper():
            g = _FONT.get(ch, _FONT[" "])
            for r in range(7):
                for col in range(5):
                    if g[r * 5 + col] == "1":
                        self.rect(
                            x + col * scale, y + r * scale, x + (col + 1) * scale, y + (r + 1) * scale, c
                        )
            x += 6 * scale

    def png(self) -> bytes:
        raw = b"".join(b"\x00" + bytes(self.px[y * self.w * 3 : (y + 1) * self.w * 3]) for y in range(self.h))

        def chunk(tag: bytes, data: bytes) -> bytes:
            return (
                struct.pack(">I", len(data))
                + tag
                + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
            )

        ihdr = struct.pack(">IIBBBBB", self.w, self.h, 8, 2, 0, 0, 0)
        return (
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b"")
        )


def text_width(s: str, scale: int = 2) -> int:
    return len(s) * 6 * scale


def bar_chart(
    labels: Sequence[str],
    values: Sequence[int],
    title: str = "",
    *,
    width: int = 640,
    height: int = 400,
    highlight: int | None = None,
) -> bytes:
    """Vertical bar chart; ``labels`` are short ASCII (e.g. "MON", "R1"), values >= 0."""
    if len(labels) != len(values):
        raise ValueError("labels and values must have the same length")
    n = max(1, len(values))
    c = _Canvas(width, height)
    left, right, top, bottom = 48, 16, 44 if title else 16, 40
    if title:
        c.text(left, 12, title[:44], TEXT, 2)
    plot_w, plot_h = width - left - right, height - top - bottom
    c.rect(left, top, left + 2, top + plot_h, AXIS)
    c.rect(left, top + plot_h, left + plot_w, top + plot_h + 2, AXIS)
    vmax = max([*values, 1])
    c.text(4, top, str(vmax)[:3], AXIS, 2)
    c.text(4, top + plot_h - 14, "0", AXIS, 2)
    slot = plot_w / n
    bw = max(4, int(slot * 0.6))
    for i, (lab, v) in enumerate(zip(labels, values, strict=True)):
        cx = left + int(slot * i + slot / 2)
        bh = int(plot_h * max(0, v) / vmax)
        colour = HIGHLIGHT if highlight == i else BAR
        c.rect(cx - bw // 2, top + plot_h - bh, cx + bw // 2, top + plot_h, colour)
        sv = str(v)
        c.text(cx - text_width(sv) // 2, max(top, top + plot_h - bh - 18), sv, TEXT, 2)
        lab = lab[: max(1, int(slot // 12))]
        c.text(cx - text_width(lab) // 2, top + plot_h + 10, lab, TEXT, 2)
    return c.png()
