import numpy as np
from PIL import Image

im = Image.open("test/real-portrait.jpg").convert("RGB")
a = np.asarray(im).astype(int)
h, w, _ = a.shape
r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]

def ascii_art(mask, wcols=80):
    hh, ww = mask.shape
    out = []
    for y in range(hh):
        row = ""
        for x in range(wcols):
            x0 = x * ww // wcols
            x1 = (x + 1) * ww // wcols
            frac = mask[y, x0:x1].mean()
            row += " .,:;=#@"[min(7, int(frac * 8))]
        out.append(row)
    return "\n".join(out)

warm = (r - g > 25) & (r - b > 45)
print("warm pixels:", warm.sum(), "/", w * h, f"({warm.sum()/(w*h):.3f})")

ys, xs = np.where(warm)
if len(xs):
    print(f"warm bbox: x[{xs.min()}..{xs.max()}] y[{ys.min()}..{ys.max()}]")

# downscale warm mask for ASCII
h2, w2 = h // 8, w // 8
warm_small = np.zeros((h2, w2))
for y in range(h2):
    for x in range(w2):
        warm_small[y, x] = warm[y * 8:(y + 1) * 8, x * 8:(x + 1) * 8].mean()
print("\n--- WARM mask (8x downsample) ---")
print(ascii_art(warm_small, 78))

# dark floor mask
dark = (r < 70) & (g < 70) & (b < 70)
print("\n--- DARK mask ---")
h2, w2 = h // 8, w // 8
dark_small = np.zeros((h2, w2))
for y in range(h2):
    for x in range(w2):
        dark_small[y, x] = dark[y * 8:(y + 1) * 8, x * 8:(x + 1) * 8].mean()
print(ascii_art(dark_small, 78))
