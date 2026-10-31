"""
Composite a transparent cutout PNG into three deliverables:
  <name>-cutout.png   : transparent cutout, edge-decontaminated
  <name>-white.jpg    : subject on pure white, 800x800, centered
  <name>-shadow.jpg   : subject on pure white with natural drop shadow, 800x800, centered

Edge decontamination strategy:
  - Cloud matting often leaves a halo of the original bg color on semi-transparent
    edge pixels. We (a) choke alpha by a couple px to drop the most contaminated
    rim, (b) pull RGB of edge pixels from nearby fully-opaque interior pixels so
    the remaining rim carries true foreground color, not bg spill.
"""
import sys, os
import numpy as np
from PIL import Image, ImageFilter

CANVAS = 800
MARGIN_RATIO = 0.08
CHOKE_PX = 4                # erode alpha this many px to drop contaminated rim
FEATHER_PX = 1.0            # soften alpha after choke
CORE_THRESHOLD = 0.95       # alpha above this counts as clean interior
BLEED_RADIUS = 28           # px to bleed interior color outward into rim
SHADOW_BLUR = 26
SHADOW_OFFSET_Y = 20
SHADOW_OPACITY = 130        # 0-255 (~51%)

def trim_to_alpha(im, pad=10):
    if im.mode != "RGBA":
        im = im.convert("RGBA")
    alpha = im.split()[-1]
    bbox = alpha.getbbox()
    if not bbox:
        return im
    l, t, r, b = bbox
    l = max(0, l - pad); t = max(0, t - pad)
    r = min(im.width, r + pad); b = min(im.height, b + pad)
    return im.crop((l, t, r, b))

def decontaminate(rgba, choke=CHOKE_PX, feather=FEATHER_PX):
    """Remove bg-color spill on edge pixels.

    1. Erode alpha -> 'core' (fully clean interior).
    2. Use core mask to bleed interior RGB outward (heavy Gaussian on RGB
       using core alpha as a guide) -> estimate of true fg color everywhere.
    3. Replace RGB everywhere with that estimate, but keep original alpha
       (post-choke). This kills the bg-color halo.
    """
    rgba = rgba.convert("RGBA")
    r, g, b, a = rgba.split()
    arr = np.array(rgba).astype(np.float32)
    rgb = arr[..., :3]
    alpha = arr[..., 3] / 255.0

    # 1. core mask: alpha very high (clean interior), then erode
    core_alpha = np.where(alpha > CORE_THRESHOLD, 1.0, 0.0).astype(np.float32)
    core_img = Image.fromarray((core_alpha * 255).astype(np.uint8), "L")
    k = choke * 2 + 1
    core_eroded = core_img.filter(ImageFilter.MinFilter(k))
    core_arr = np.array(core_eroded).astype(np.float32) / 255.0

    # 2. bleed interior RGB outward: composite RGB using core as a solid layer,
    #    then heavily blur.
    rgb_masked = rgb * core_arr[..., None]
    weight = core_arr.copy()

    rgb_img = Image.fromarray(np.clip(rgb_masked, 0, 255).astype(np.uint8), "RGB")
    w_img = Image.fromarray(np.clip(weight * 255, 0, 255).astype(np.uint8), "L")

    rgb_blur = np.array(rgb_img.filter(ImageFilter.GaussianBlur(BLEED_RADIUS))).astype(np.float32)
    w_blur = np.array(w_img.filter(ImageFilter.GaussianBlur(BLEED_RADIUS))).astype(np.float32) / 255.0

    w_safe = np.maximum(w_blur, 1e-3)
    fg_rgb = rgb_blur / w_safe[..., None]
    fg_rgb = np.clip(fg_rgb, 0, 255)

    # 3. use original RGB deep in interior (where core==1), use fg estimate elsewhere
    interior_mask = core_arr[..., None]
    clean_rgb = rgb * interior_mask + fg_rgb * (1.0 - interior_mask)

    # 4. choke the alpha slightly to drop the worst rim, then feather
    a_img = Image.fromarray((alpha * 255).astype(np.uint8), "L")
    a_choked = a_img.filter(ImageFilter.MinFilter(k))
    if feather > 0:
        a_choked = a_choked.filter(ImageFilter.GaussianBlur(feather))
    a_new = np.array(a_choked).astype(np.float32) / 255.0
    # keep alpha <= original alpha (don't grow subject)
    a_new = np.minimum(a_new, alpha)

    out = np.dstack([clean_rgb, a_new * 255])
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")

def fit_to_canvas(im, canvas=CANVAS, margin=MARGIN_RATIO):
    max_dim = int(canvas * (1 - 2 * margin))
    w, h = im.size
    scale = max_dim / max(w, h)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    return im.resize((nw, nh), Image.LANCZOS)

def make_shadow(subj_rgba, blur=SHADOW_BLUR, off_y=SHADOW_OFFSET_Y, opacity=SHADOW_OPACITY):
    alpha = subj_rgba.split()[-1]
    shadow = Image.new("RGBA", subj_rgba.size, (0, 0, 0, 0))
    black = Image.new("RGBA", subj_rgba.size, (0, 0, 0, 255))
    shadow.paste(black, (0, 0), alpha)
    r, g, b, a = shadow.split()
    a = a.point(lambda v: min(255, int(v * opacity / 255)))
    shadow = Image.merge("RGBA", (r, g, b, a))
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    offset_shadow = Image.new("RGBA", subj_rgba.size, (0, 0, 0, 0))
    offset_shadow.paste(shadow, (0, off_y), shadow)
    return offset_shadow

def process(src_png, out_dir, name):
    cutout_raw = Image.open(src_png).convert("RGBA")
    cutout_raw = trim_to_alpha(cutout_raw, pad=12)
    cutout = decontaminate(cutout_raw)

    cutout_path = os.path.join(out_dir, f"{name}-cutout.png")
    cutout.save(cutout_path, "PNG", optimize=True)

    subj = fit_to_canvas(cutout)
    sw, sh = subj.size
    ox = (CANVAS - sw) // 2
    oy = (CANVAS - sh) // 2

    # white bg
    white = Image.new("RGB", (CANVAS, CANVAS), (255, 255, 255))
    white.paste(subj, (ox, oy), subj)
    white_path = os.path.join(out_dir, f"{name}-white.jpg")
    white.save(white_path, "JPEG", quality=95, subsampling=1)

    # shadow version
    shadow_rgba = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    shadow_layer = make_shadow(subj)
    shadow_rgba.paste(shadow_layer, (ox, oy), shadow_layer)
    canvas_rgba = Image.new("RGBA", (CANVAS, CANVAS), (255, 255, 255, 255))
    canvas_rgba = Image.alpha_composite(canvas_rgba, shadow_rgba)
    canvas_rgba.paste(subj, (ox, oy), subj)
    shadow_path = os.path.join(out_dir, f"{name}-shadow.jpg")
    canvas_rgba.convert("RGB").save(shadow_path, "JPEG", quality=95, subsampling=1)

    print(f"OK  {name}: cutout {cutout.size}, canvas {CANVAS}x{CANVAS}")
    return cutout_path, white_path, shadow_path

if __name__ == "__main__":
    src, out_dir, name = sys.argv[1], sys.argv[2], sys.argv[3]
    process(src, out_dir, name)
