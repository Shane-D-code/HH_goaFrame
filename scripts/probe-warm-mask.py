import numpy as np
from PIL import Image
import sys

sys.path.insert(0, "scripts")
from probe_validator_mod import compute_metrics, assess  # noqa


def build_warm_mask():
    im = Image.open("test/real-portrait.jpg").convert("RGB")
    a = np.asarray(im).astype(int)
    r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    warm = (r - g > 25) & (r - b > 45)
    h, w = warm.shape
    mask = warm.astype(np.float32)
    return mask, w, h


for name, fn in [
    ("WARM mask", build_warm_mask),
]:
    m, w, h = fn()
    # run at native res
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

    # also at mask resolution (804x1024) to compare apples-to-apples with model mask
    im = Image.fromarray((m * 255).astype(np.uint8)).resize((804, 1024), Image.BILINEAR)
    m2 = np.asarray(im).astype(np.float32) / 255.0
    met = compute_metrics(m2, 804, 1024)
    a = assess(met)
    print(f"--- {name} resized 804x1024 ---")
    for k, v in met.items():
        print(f"  {k}: {round(v,3) if isinstance(v,float) else v}")
    print("  ASSESSMENT:", a)
