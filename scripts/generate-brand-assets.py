#!/usr/bin/env python3
"""Generate Alphabolt bot brand graphics from scratch.

Emblem: rounded square tile, diagonal gradient #7C3AED to #A855F7,
with a white bold A. Wordmark: "Alphabolt" only. No other text anywhere.
SVGs are hand written; PNGs are drawn with PIL using the same geometry.
"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")
os.makedirs(ASSETS, exist_ok=True)

VIOLET = (124, 58, 237)   # #7C3AED
VIOLET2 = (168, 85, 247)  # #A855F7
BG = (10, 10, 15)         # #0A0A0F
TEXT = (244, 242, 250)    # #F4F2FA
WHITE = (255, 255, 255)

BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def gradient_tile(size, radius):
    """Diagonal gradient rounded square tile, RGBA."""
    grad = Image.linear_gradient("L").resize((size, size))
    base = Image.new("RGB", (size, size), VIOLET)
    top = Image.new("RGB", (size, size), VIOLET2)
    tile = Image.composite(top, base, grad).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1],
                                           radius=radius, fill=255)
    tile.putalpha(mask)
    return tile


def draw_a(draw, cx, cy, font):
    """White bold A, centred on (cx, cy)."""
    draw.text((cx, cy), "A", font=font, fill=WHITE, anchor="mm")


def gradient_bar(img, x, y, w, h, radius):
    """Small horizontal gradient bar, composited onto img."""
    grad = Image.linear_gradient("L").resize((w, h))
    base = Image.new("RGB", (w, h), VIOLET)
    top = Image.new("RGB", (w, h), VIOLET2)
    bar = Image.composite(top, base, grad).convert("RGBA")
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w - 1, h - 1],
                                           radius=radius, fill=255)
    bar.putalpha(mask)
    img.alpha_composite(bar, (x, y))


# ---------------------------------------------------------------- logo SVG
LOGO_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Alphabolt logo">
  <title>Alphabolt logo</title>
  <desc>Purple A emblem with the Alphabolt wordmark</desc>
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7C3AED"/>
      <stop offset="1" stop-color="#A855F7"/>
    </linearGradient>
  </defs>
  <rect x="156" y="92" width="200" height="200" rx="52" fill="url(#g)"/>
  <text x="256" y="246" text-anchor="middle" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="150" font-weight="800" fill="#FFFFFF">A</text>
  <text x="256" y="382" text-anchor="middle" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="72" font-weight="800" fill="#F4F2FA">Alphabolt</text>
  <rect x="216" y="412" width="80" height="8" rx="4" fill="url(#g)"/>
</svg>
"""

# -------------------------------------------------------------- banner SVG
BANNER_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 500" width="1600" height="500" role="img" aria-label="Alphabolt banner">
  <title>Alphabolt banner</title>
  <desc>Dark royal purple banner with the purple A emblem and the Alphabolt wordmark</desc>
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7C3AED"/>
      <stop offset="1" stop-color="#A855F7"/>
    </linearGradient>
    <radialGradient id="glowA" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#7C3AED" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#7C3AED" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowB" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#A855F7" stop-opacity="0.2"/>
      <stop offset="1" stop-color="#A855F7" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="500" fill="#0A0A0F"/>
  <circle cx="250" cy="250" r="280" fill="url(#glowA)"/>
  <circle cx="1420" cy="70" r="240" fill="url(#glowB)"/>
  <rect x="110" y="100" width="300" height="300" rx="72" fill="url(#g)"/>
  <text x="260" y="328" text-anchor="middle" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="220" font-weight="800" fill="#FFFFFF">A</text>
  <text x="470" y="290" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="150" font-weight="800" fill="#F4F2FA">Alphabolt</text>
  <rect x="472" y="330" width="120" height="10" rx="5" fill="url(#g)"/>
</svg>
"""

with open(os.path.join(ASSETS, "logo.svg"), "w") as f:
    f.write(LOGO_SVG)
with open(os.path.join(ASSETS, "banner.svg"), "w") as f:
    f.write(BANNER_SVG)

# ---------------------------------------------------------------- logo PNG
img = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
tile = gradient_tile(400, 104)
img.paste(tile, (312, 184), tile)
d = ImageDraw.Draw(img)
draw_a(d, 512, 384, ImageFont.truetype(BOLD, 280))
font = ImageFont.truetype(BOLD, 144)
word = "Alphabolt"
tw = d.textlength(word, font=font)
d.text(((1024 - tw) / 2, 664), word, font=font, fill=TEXT)
gradient_bar(img, 432, 834, 160, 16, 8)
img.save(os.path.join(ASSETS, "logo.png"), optimize=True)

# -------------------------------------------------------------- banner PNG
img = Image.new("RGBA", (1600, 500), BG + (255,))
glow = Image.new("RGBA", (1600, 500), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([250 - 280, 250 - 280, 250 + 280, 250 + 280],
           fill=VIOLET + (70,))
gd.ellipse([1420 - 240, 70 - 240, 1420 + 240, 70 + 240],
           fill=VIOLET2 + (50,))
glow = glow.filter(ImageFilter.GaussianBlur(90))
img.alpha_composite(glow)
tile = gradient_tile(300, 72)
img.paste(tile, (110, 100), tile)
d = ImageDraw.Draw(img)
draw_a(d, 260, 250, ImageFont.truetype(BOLD, 210))
font = ImageFont.truetype(BOLD, 150)
tw = d.textlength(word, font=font)
print("banner wordmark width:", round(tw), "ends at x:", 470 + round(tw))
d.text((470, 175), word, font=font, fill=TEXT)
gradient_bar(img, 472, 330, 120, 10, 5)
img.convert("RGB").save(os.path.join(ASSETS, "banner.png"), optimize=True)

print("done")
for name in ["logo.svg", "logo.png", "banner.svg", "banner.png"]:
    p = os.path.join(ASSETS, name)
    print(name, os.path.getsize(p), "bytes")
