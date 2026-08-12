import sys
import numpy as np
from PIL import Image

sys.path.insert(0, "scripts")
from probe_validator_mod import compute_metrics, assess

SLAB_OCC = 0.85
SLAB_MIN_H = 0.05
MASK_FG = 0.5
BINS = 8


def build_hist(px, coords, bins=BINS):
    hist = np.zeros((bins, bins, bins), dtype=np.float32)
    if len(coords[0]) == 0:
        return hist
    r = px[coords[0], coords[1], 0]
    g = px[coords[0], coords[1], 1]
    b = px[coords[0], coords[1], 2]
    idx = (np.minimum(255, r) * bins // 256).astype(int), \
          (np.minimum(255, g) * bins // 256).astype(int), \
          (np.minimum(255, b) * bins // 256).astype(int)
    np.add.at(hist, idx, 1)
    return hist


def refine(mask, px):
    h, w = mask.shape
    row_occ = (mask >= MASK_FG).sum(axis=1) / w
    # foreground bottom edge
    ys = np.where((mask >= MASK_FG).sum(axis=1) > 0)[0]
    if len(ys) == 0:
        return mask, None
    max_y = ys.max()
    # contiguous slab from bottom of foreground
    slab_start = max_y
    while slab_start > 0 and row_occ[slab_start] >= SLAB_OCC:
        slab_start -= 1
    slab_start += 1
    slab_h = max_y - slab_start + 1
    if slab_h < max(SLAB_MIN_H * h, 4):
        return mask, None
    print(f"  slab rows {slab_start}..{max_y} (h={slab_h})")

    # person samples: mask-positive pixels above the slab
    py, px_ = np.where((mask >= MASK_FG))
    above = py < slab_start - 3
    person_y, person_x = py[above], px_[above]
    ph = build_hist(px, (person_y, person_x))

    # background samples: (a) trimmed band rows below max_y, (b) mask-negative
    # pixels in rows [0..max_y], (c) frame borders
    bg_y, bg_x = [], []
    if max_y + 1 < h:
        yy, xx = np.meshgrid(np.arange(max_y + 1, h), np.arange(w), indexing="ij")
        bg_y.append(yy.ravel()); bg_x.append(xx.ravel())
    neg = mask < MASK_FG
    bg_y.append(np.where(neg)[0]); bg_x.append(np.where(neg)[1])
    bg_y = np.concatenate(bg_y); bg_x = np.concatenate(bg_x)
    bh = build_hist(px, (bg_y, bg_x))

    # classify slab pixels by ratio of person vs background histogram weights
    slab = mask >= MASK_FG
    slab[:slab_start, :] = False
    slab[max_y + 1:, :] = False
    if slab.sum() == 0:
        return mask, None
    sy, sx = np.where(slab)
    r = px[sy, sx, 0]; g = px[sy, sx, 1]; b = px[sy, sx, 2]
    ri = (np.minimum(255, r) * BINS // 256).astype(int)
    gi = (np.minimum(255, g) * BINS // 256).astype(int)
    bi = (np.minimum(255, b) * BINS // 256).astype(int)
    pw = ph[ri, gi, bi]
    bw = bh[ri, gi, bi]
    pw = pw / max(1, ph.sum())
    bw = bw / max(1, bh.sum())
    ratio = pw / (bw + 1e-6)
    keep = np.zeros((h, w), bool)
    keep[sy, sx] = ratio >= 1.0
    print(f"  slab pixels {slab.sum()}, kept {keep.sum()} ({keep.sum()/max(1,slab.sum()):.2f})")
    remove = slab & ~keep
    out = mask.copy()
    out[remove] = 0
    return out, {"slabStart": slab_start, "slabEnd": max_y}


def main():
    # source at mask resolution (analysis canvas 804x1024)
    src = Image.open("test/real-portrait.jpg").convert("RGB")
    src = src.resize((804, 1024), Image.BILINEAR)
    px = np.asarray(src).astype(np.float32)

    for name, path in [
        ("CLEANED", "scripts/out/diag-cleaned-mask.png"),
        ("RAW", "scripts/out/diag-raw-mask.png"),
    ]:
        im = Image.open(path).convert("L")
        mask = np.asarray(im).astype(np.float32) / 255.0
        met = compute_metrics(mask, 804, 1024)
        print(f"=== {name} BEFORE ===")
        print("   assessment:", assess(met))

        refined, info = refine(mask, px)
        met = compute_metrics(refined, 804, 1024)
        print(f"=== {name} AFTER ===")
        for k, v in met.items():
            print(f"   {k}: {round(v,3) if isinstance(v,float) else v}")
        print("   assessment:", assess(met))
        Image.fromarray((refined * 255).astype(np.uint8)).save(
            f"scripts/out/refined-{name.lower()}.png")


if __name__ == "__main__":
    main()
