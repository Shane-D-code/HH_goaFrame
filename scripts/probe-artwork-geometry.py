import numpy as np
from PIL import Image

im = Image.open("public/assets/stamp-artwork.png").convert("RGB")
a = np.asarray(im).astype(int)
w, h = im.size
SC = max(1440 / w, 1800 / h)
DX = (1440 - w * SC) / 2
DY = (1800 - h * SC) / 2
print(f"scale={SC:.4f} dx={DX:.2f} dy={DY:.2f}")

def near(t, tol):
    return (np.abs(a[:, :, 0] - t[0]) <= tol) & (np.abs(a[:, :, 1] - t[1]) <= tol) & (np.abs(a[:, :, 2] - t[2]) <= tol)

def components(mask, min_count=50):
    from scipy.ndimage import label, find_objects
    lab, n = label(mask, structure=np.ones((3, 3)))
    out = []
    for i in range(1, n + 1):
        m = lab == i
        c = int(m.sum())
        if c < min_count:
            continue
        ys, xs = np.where(m)
        x0, x1 = int(xs.min()), int(xs.max())
        y0, y1 = int(ys.min()), int(ys.max())
        out.append((x0, x1, y0, y1, c))
    return out

try:
    from scipy.ndimage import label
    HAVE = True
except ImportError:
    HAVE = False
    print("no scipy, falling back to simple bbox")

def simple_bbox(mask):
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return []
    return [(int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max()), len(xs))]

def show(tag, mask):
    print(f"\n{tag}")
    regions = components(mask) if HAVE else simple_bbox(mask)
    for x0, x1, y0, y1, c in sorted(regions, key=lambda r: r[2]):
        rr = (round(x0 * SC + DX, 1), round(y0 * SC + DY, 1),
              round(x1 * SC + DX, 1), round(y1 * SC + DY, 1))
        print(f"  art x[{x0}..{x1}] y[{y0}..{y1}] px={c} -> render {rr}")

show("OCHRE SUN (~245,193,66) tol25", near((245, 193, 66), 25))
show("RED/PINK BADGE (~228,50,100) tol35", near((228, 50, 100), 35))
show("PURE RED-ISH (~190,42,83) tol30", near((190, 42, 83), 30))
show("DEEP GREEN (~38,75,40) tol25", near((38, 75, 40), 25))
show("WHITE PALE (~254,249,220) tol12", near((254, 249, 220), 12))

# Row profile of the red/pink badge across full width
print("\nred/pink badge row coverage (tol 35 from 228,50,100):")
redmask = near((228, 50, 100), 35)
rowsum = redmask.sum(axis=1)
for y in range(h):
    if rowsum[y] > 0:
        xs = np.where(redmask[y])[0]
        print(f"  y={y} render_y={y*SC+DY:.0f} cols={rowsum[y]} x[{xs.min()}..{xs.max()}]")

# Row profile of ochre sun
print("\nochre sun row coverage (tol 25):")
sunmask = near((245, 193, 66), 25)
rowsum = sunmask.sum(axis=1)
sun_rows = [(y, int(rowsum[y])) for y in range(h) if rowsum[y] > 0]
if sun_rows:
    ys = [r[0] for r in sun_rows]
    print(f"  y range {min(ys)}..{max(ys)} render {min(ys)*SC+DY:.0f}..{max(ys)*SC+DY:.0f}")
    for y, c in sun_rows[::3]:
        xs = np.where(sunmask[y])[0]
        print(f"  y={y} render_y={y*SC+DY:.0f} cols={c} x[{xs.min()}..{xs.max()}]")
