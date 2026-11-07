# The rgb32 trio's band-semantics fit — dataset + model runner

[中文同文（双语合一）。]

The parked 32-bit trio (selective-color 4.38 / black-white-tint 4.22 /
photo-filter 2.98) rests on Photoshop's unmodeled 32-bit clamp/blend
semantics. This folder carries everything the bounded numeric fit needs:

- `rgb32-fit.json` — per-region tables for all three corpus files
  (196 regions each): base color / Photoshop's expected output (the stored
  composite's raw float32 planes, sRGB-encoded — the domain verification
  per-patch: re-encoding reproduces the base colors) / our engine's output,
  plus each file's full adjustment parameters.
- `fit-model.py` — the model-space runner: domain (linear/encoded) ×
  CMYK decomposition × relative/absolute × order × K-role × band-membership
  shape, scored against the isolated pure-band responses (the blue gradient
  rows = pure blues-band; the orange patch = pure reds-band; whites =
  identity checks).

## Hand-fit negatives (2026-11-07 — do not retry)

- G response is NOT affine in g_lin (residual peaks at g_lin ≈ 0.21)
- NOT the naive relative-M model `(1−0.8·(1−g))`: predicts G_enc 51 at
  g=0, PS reads 41
- NOT a constant power of g_lin (exponent drifts 0.82 → 0.91)
- NOT `1−(1−g)^0.8`
- The B drop vs (1−g) is not a constant multiple in either domain
- The naive K-multiply darkens B uniformly (242.2 constant) — PS's B varies
  248.7 → 254.8 with g: **band membership fades along the gradient** (blue
  → cyan), which is the missing structural piece

Regenerate the dataset: `compo-rs psd-import <corpus rgb32 file> <dir>` +
`compo-rs render`, then decode the stored composite's raw float32 planes
and sRGB-encode them (the recipe in main-line-status 2026-11-07 (3)).
