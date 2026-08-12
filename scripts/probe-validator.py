import numpy as np
from PIL import Image

MASK_FG = 0.5
FLAT_TOL_PX = 3
BAND_FRACTION = 0.05
HEAD_BAND_FRACTION = 0.3


def compute_metrics(data, width, height):
    total = width * height
    fg = data >= MASK_FG
    fg_count = int(fg.sum())
    ys, xs = np.where(fg)
    if len(xs) == 0:
        return None
    x0, x1 = xs.min(), xs.max()
    y0, y1 = ys.min(), ys.max()
    bw, bh = x1 - x0 + 1, y1 - y0 + 1

    def is_fg(x, y):
        return data[y, x] >= MASK_FG

    # edge occupancy
    bottom_edge = sum(1 for x in range(x0, x1 + 1) if is_fg(x, y1))
    top_edge = sum(1 for x in range(x0, x1 + 1) if is_fg(x, y0))
    left_edge = sum(1 for y in range(y0, y1 + 1) if is_fg(x0, y))
    right_edge = sum(1 for y in range(y0, y1 + 1) if is_fg(x1, y))

    band_h = max(1, round(bh * BAND_FRACTION))
    band_fg = int(fg[y1 - band_h + 1:y1 + 1, x0:x1 + 1].sum())

    tol = max(FLAT_TOL_PX, round(bh * 0.01))
    flat = 0
    cols = 0
    for x in range(x0, x1 + 1):
        col = fg[y0:y1 + 1, x]
        idx = np.where(col)[0]
        if len(idx):
            cols += 1
            bottom = y0 + idx[-1]
            if abs(bottom - y1) <= tol:
                flat += 1

    # largest connected component (4-conn) via simple BFS
    from collections import deque
    visited = np.zeros((height, width), bool)
    largest = 0
    for i in range(total):
        if fg.flat[i] and not visited.flat[i]:
            size = 0
            q = deque([i])
            visited.flat[i] = True
            while q:
                p = q.popleft()
                size += 1
                cx, cy = p % width, p // width
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if 0 <= nx < width and 0 <= ny < height and not visited[ny, nx] and fg[ny, nx]:
                        visited[ny, nx] = True
                        q.append(ny * width + nx)
            largest = max(largest, size)

    # border touch
    border_fg = int(fg[0, :].sum()) + int(fg[-1, :].sum()) + int(fg[:, 0].sum()) + int(fg[:, -1].sum())
    total_border = 2 * width + 2 * height - 4

    return {
        "bounds": (x0, y0, bw, bh),
        "foregroundRatio": fg_count / total,
        "foregroundWidthRatio": bw / width,
        "foregroundHeightRatio": bh / height,
        "boundsFillRatio": fg_count / (bw * bh),
        "bottomEdgeOccupancy": bottom_edge / bw,
        "bottomBandOccupancy": band_fg / (bw * band_h),
        "flatBottomRatio": flat / cols if cols else 0,
        "leftEdgeOccupancy": left_edge / bh,
        "rightEdgeOccupancy": right_edge / bh,
        "topEdgeOccupancy": top_edge / bw,
        "edgeTouchRatio": border_fg / total_border,
        "largestConnectedComponentRatio": largest / fg_count,
    }


def assess(m):
    reasons = []
    penalty = 0
    if m["foregroundRatio"] < 0.004:
        penalty += 1
        reasons.append("no coherent foreground")
    else:
        if m["bottomEdgeOccupancy"] >= 0.85 and m["flatBottomRatio"] >= 0.85 and m["foregroundWidthRatio"] >= 0.75:
            penalty += 0.35
            reasons.append("near-full-width flat-bottom slab")
        if m["boundsFillRatio"] >= 0.9 and m["largestConnectedComponentRatio"] >= 0.9 and (
            m["leftEdgeOccupancy"] >= 0.7 or m["rightEdgeOccupancy"] >= 0.7 or m["bottomEdgeOccupancy"] >= 0.7 or m["edgeTouchRatio"] >= 0.25
        ):
            penalty += 0.3
            reasons.append("near-rectangular region touching edge")
        if m["foregroundWidthRatio"] >= 0.8 and m["bottomBandOccupancy"] >= 0.85 and m["bottomEdgeOccupancy"] >= 0.85:
            penalty += 0.2
            reasons.append("full-width band with fully occupied bottom")
        if (m["leftEdgeOccupancy"] >= 0.85 or m["rightEdgeOccupancy"] >= 0.85) and m["foregroundWidthRatio"] >= 0.6 and m["boundsFillRatio"] >= 0.7:
            penalty += 0.15
            reasons.append("edge-to-edge slab")
        if m["boundsFillRatio"] >= 0.95 and m["foregroundWidthRatio"] >= 0.95 and m["foregroundHeightRatio"] >= 0.95:
            penalty += 0.4
            reasons.append("near-full-frame rectangle")
    quality = max(0, round((1 - penalty) * 1000) / 1000)
    return {"valid": len(reasons) == 0, "quality": quality, "reasons": reasons}


def load_mask(path, scale=1):
    im = Image.open(path).convert("L")
    w, h = im.size
    a = np.asarray(im).astype(np.float32) / 255.0
    if scale != 1:
        nh, nw = int(h * scale), int(w * scale)
        a = np.asarray(im.resize((nw, nh), Image.BILINEAR)).astype(np.float32) / 255.0
        w, h = nw, nh
    return a, w, h


for name, path in [
    ("RAW selfie mask", "scripts/out/diag-raw-mask.png"),
    ("CLEANED selfie mask", "scripts/out/diag-cleaned-mask.png"),
]:
    m, w, h = load_mask(path)
    met = compute_metrics(m, w, h)
    if not met:
        print(name, "EMPTY")
        continue
    a = assess(met)
    print(f"--- {name} ({w}x{h}) ---")
    for k, v in met.items():
        print(f"  {k}: {round(v,3) if isinstance(v,float) else v}")
    print("  ASSESSMENT:", a)
    print()
