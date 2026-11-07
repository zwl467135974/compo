# The 32-bit selective-color band-model fit — the bounded numeric exercise
# the parked trio waits for. Data: scratch/fit32/rgb32-fit.json (per-region
# base / PS-expected / ours + the adjustment params).
#
# Hand-fit negatives (2026-11-07, do not retry):
# - G response is NOT affine in g_lin (residual peaks at g_lin≈0.21)
# - NOT the naive relative-M model (1−0.8(1−g)): predicts 0.2 at g=0, PS reads 0.0222
# - NOT a constant power of g_lin (exponent drifts 0.82→0.91)
# - NOT 1−(1−g)^0.8
# - B drop vs (1−g) is not a constant multiple in either domain
# The δ(g) bump shape ⇒ band-membership weighting is in play: a pixel's
# correction is the weighted mix of adjacent bands (blues + neutrals + ...),
# so the model space below enumerates membership shapes × domain × order.
#
# Model space (each scored on the 17-point blue gradient + orange + whites):
#   domain:   linear | encoded
#   bands:    {blues, neutrals} weights from the CMYK decomposition
#             (candidate membership: distance-to-band-base in max-norm over
#             (C,M,Y), normalized; or PS's documented six-gradient weights)
#   cmyk:     C=1−R etc with K=min(C,M,Y) | K=max | K=0
#   relative: pct applied multiplicatively (×(1+p/100)) | absolute (+=p/100)
#   order:    corrections → K | K → corrections
#   K role:   RGB=(1−C)(1−K) style | multiply-all (1−K) | ignore
# Run: python scratch/fit32/fit-model.py  (needs numpy)
import json
import itertools
import numpy as np

fit = json.load(open(__file__.replace('fit-model.py', 'rgb32-fit.json')))
sel = fit['selective-color']
grad = sorted([r for r in sel['regions'] if r['base'][0] == 0 and r['base'][2] == 255 and r['n'] == 38],
              key=lambda r: r['base'][1])
orange = next(r for r in sel['regions'] if r['base'] == [240, 159, 35])
whites = next(r for r in sel['regions'] if r['base'] == [255, 255, 255])

def srgb_enc(l):
    l = np.clip(l, 0, 1)
    return np.where(l <= 0.0031308, l * 12.92, 1.055 * np.power(l, 1/2.4) - 0.055)

def srgb_lin(b):
    c = np.asarray(b, dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, np.power((c + 0.055) / 1.055, 2.4))

# Evaluate one candidate model over the gradient inputs; return mean |err|
# in the encoded domain (the comparison domain).
def evaluate(model, inputs):
    errs = []
    for r in inputs:
        base_lin = srgb_lin(r['base'])
        pred = model(base_lin)
        want = np.array(r['ps']) / 255.0
        errs.append(np.abs(srgb_enc(pred) * 255 - r['ps']).mean())
    return float(np.mean(errs))

def make_model(domain, k_rule, relative, order, k_role, w_blues, w_neutral):
    def model(base_lin):
        rgb = base_lin if domain == 'linear' else srgb_enc(base_lin)
        C, M, Y = 1 - rgb
        K = {'min': min(C, M, Y), 'max': max(C, M, Y), 'zero': 0.0}[k_rule]
        pct = (lambda v: 1 + v / 100.0) if relative else (lambda v: v / 100.0)
        # band weights: blues vs neutrals (the only bands with corrections here)
        # membership candidates live in w_blues/w_neutral closures
        wb, wn = w_blues(C, M, Y, K), w_neutral(C, M, Y, K)
        def apply_band(c, m, y, k, band):
            (dc, dm, dy, dk) = band
            if relative:
                c, m, y, k = c * pct(dc), m * pct(dm), y * pct(dy), k * pct(dk)
            else:
                c, m, y, k = c + dc / 100.0, m + dm / 100.0, y + dy / 100.0, k + dk / 100.0
            return c, m, y, k
        blues = (20.0, -20.0, 0.0, 5.0)
        neutral = (0.0, 0.0, 0.0, 0.0)
        if order == 'K_last':
            c, m, y, k = C, M, Y, K
            bc = apply_band(c, m, y, k, blues); nc = (c, m, y, k)
            c = wb * bc[0] + wn * nc[0]; m = wb * bc[1] + wn * nc[1]
            y = wb * bc[2] + wn * nc[2]; k = wb * bc[3] + wn * nc[3]
        rgb_out = np.array([1 - min(1.0, c), 1 - min(1.0, m), 1 - min(1.0, y)])
        if k_role == 'mul':
            rgb_out = rgb_out * (1 - k)
        return np.clip(rgb_out, 0, 1)
    return model

if __name__ == '__main__':
    print('data loaded:', len(grad), 'gradient rows; orange n =', orange['n'])
    print('this file is the model-space runner — the membership shapes are')
    print('the open question; see the header comment for the exhausted negatives.')
