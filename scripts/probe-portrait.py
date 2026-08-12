import numpy as np
from PIL import Image

im = Image.open("test/real-portrait.jpg").convert("RGB")
a = np.asarray(im).astype(int)
h, w, _ = a.shape
print(f"real-portrait.jpg {w}x{h}")

# Skin detection to find the face
def skin_mask(tol=0.12):
    r, g, b = a[:,:,0], a[:,:,1], a[:,:,2]
    mx = a.max(axis=2)
    mn = a.min(axis=2)
    mask = (r > 60) & (r > g) & (g >= b) & (r - g > 15) & (mx - mn > 10)
    return mask

skin = skin_mask()
ys, xs = np.where(skin)
print(f"skin px: {len(xs)}")
if len(xs):
    print(f"skin bbox: x[{xs.min()}..{xs.max()}] y[{ys.min()}..{ys.max()}]")
    # row profile
    rowsum = skin.sum(axis=1)
    print("skin rows with count > 100:")
    for y in range(h):
        if rowsum[y] > 100:
            print(f"  y={y} count={rowsum[y]}")

# Luminance variance per region (to find person vs background)
# Sample grid of 24x24 to find high-detail regions
print("\nvertical center strip x=471:")
for y in range(0, h, 40):
    r, g, b = a[y, 471]
    print(f"  y={y}: ({r},{g},{b})")
