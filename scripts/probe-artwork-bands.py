import numpy as np
from PIL import Image

im = Image.open("public/assets/stamp-artwork.png").convert("RGBA")
a = np.asarray(im)
w, h = im.size
SC = max(1440 / w, 1800 / h)
DY = (1800 - h * SC) / 2
def rY(y):
    return y * SC + DY

alpha = a[:, :, 3]
print(f"artwork {w}x{h} scale={SC:.4f} dy={DY:.2f}")
print("fully opaque?", (alpha == 255).all())

# color histogram of every 40th artwork row (render coords in brackets)
for y in range(0, h, 40):
    row = a[y]
    opaque = (alpha[y] > 0).mean()
    # dominant color bucket
    r, g, b = row[:, 0].mean(), row[:, 1].mean(), row[:, 2].mean()
    print(f"art y={y:3d} render_y={rY(y):6.0f} opaque={opaque*100:5.1f}% avg_rgb=({r:3.0f},{g:3.0f},{b:3.0f})")

# row profile of "cream paper" (~254,249,220) vs sea color vs waves, near bottom
for y in range(740, h, 4):
    row = alpha[y]
    op = (row > 0).mean()
    if op < 0.1:
        continue
    # nearest to cream
    px = a[y].astype(int)
    near_cream = ((np.abs(px[:,0]-254)<=14)&(np.abs(px[:,1]-249)<=14)&(np.abs(px[:,2]-220)<=14)).mean()
    dark = ((px[:,0]<90)&(px[:,1]<110)&(px[:,2]<90)).mean()
    green = ((px[:,0]<90)&(px[:,1]>70)&(px[:,1]<160)&(px[:,2]<100)).mean()
    print(f"art y={y:3d} render_y={rY(y):6.0f} cream={near_cream*100:5.1f}% dark={dark*100:5.1f}% green={green*100:5.1f}%")
