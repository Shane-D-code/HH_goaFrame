import sys
from PIL import Image

# spec: (path, (x_scale_from, y_scale_from)) where from is the design canvas size
SPECS = [
    ("scripts/out/02-stamp-selfie.png", 1440, 1800),
    ("scripts/out/04-stamp-landscape.png", 1440, 1800),
    ("scripts/out/05-stamp-offcenter.png", 1440, 1800),
    ("scripts/out/06-builder-card.png", 1440, 1800),
]

def analyze(path, DW, DH):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    sx, sy = w / DW, h / DH
    print(f"\n=== {path} ({w}x{h}, from {DW}x{DH}) ===")

    def at(design_x, design_y):
        return px[min(int(design_x * sx), w - 1), min(int(design_y * sy), h - 1)]

    regions = {}
    if DW == 1440:
        regions = {
            "corner(0,0)": (0, 0),
            "forest-top(720,20)": (720, 20),
            "forest-left(20,900)": (20, 900),
            "scallop(720,90)": (720, 90),
            "print-line(720,132)": (720, 132),
            "band(720,160)": (720, 160),
            "paper(720,400)": (720, 400),
            "photo(720,880)": (720, 880),
            "photo-upper(500,600)": (500, 600),
            "photo-right(1000,880)": (1000, 880),
            "photo-bl(420,1200)": (420, 1200),
            "bottom-zone(200,1390)": (200, 1390),
            "slogan-left(1300,1400)": (1300, 1400),
        }
    else:
        regions = {
            "corner(0,0)": (0, 0),
            "header(720,120)": (720, 120),
            "header-bottom-scallop(720,262)": (720, 262),
            "photo(720,700)": (720, 700),
            "photo-left(120,700)": (120, 700),
            "name-area(120,1300)": (120, 1300),
            "chip(300,1500)": (300, 1500),
            "footer(720,1620)": (720, 1620),
            "footer-top-scallop(720,1536)": (720, 1536),
        }

    for name, (x, y) in regions.items():
        print(f"  {name}: {at(x, y)}")

    colors = {
        "forest #08713F": (8, 113, 63),
        "cream #FFF8E8": (255, 248, 232),
        "yellow #FFD400": (255, 212, 0),
        "pink #FF007A": (255, 0, 122),
        "dark #062D22": (6, 45, 34),
    }
    counts = {k: 0 for k in colors}
    step = 6
    for y in range(0, h, step):
        for x in range(0, w, step):
            r, g, b = px[x, y]
            for name, (cr, cg, cb) in colors.items():
                if abs(r - cr) < 20 and abs(g - cg) < 20 and abs(b - cb) < 20:
                    counts[name] += 1
    total = (w // step) * (h // step)
    print("  color presence (%):")
    for name, c in counts.items():
        print(f"    {name}: {100*c/total:.1f}")

for p, dw, dh in SPECS:
    analyze(p, dw, dh)
