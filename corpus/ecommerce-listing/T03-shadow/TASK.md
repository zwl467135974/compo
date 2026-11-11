# T03 — grounded shadow 落地阴影/投影合成

Task card #3 of [ecommerce-listing](../README.md) — serial after T02
([PROGRESS.md](../PROGRESS.md)). Status: **closed 2026-10-31 — 5 PASS /
2 attributed SKIP.**

The listing shadow frame (主图 2–4): the product on white WITH a grounded
drop shadow — the depth cue that separates a floating cutout from a
product "standing" on the surface.

## Task 任务

- **Input 输入:** same raw ladder as T01/T02 (shared matte pipeline)
- **Deliverable 交付物:** `<material-stem>.jpg`, 800×800, white bg, product
  + grounded drop shadow
- **Method 方法:** compo's PS drop-shadow layer effect (format v2
  `effects.shadow` — angle/distance/blur/color/opacity) via
  `updateLayer`, under-effect (never darkens the product). Spec params:
  angle 90 (straight DOWN — the verified convention, F15: compo matches PS, angle 90 drops the shadow below the subject; the earlier −90 here and in the generators rendered the shadow ABOVE, an erratum caught by campaign T01's A/B and re-verified in the F15 fix round), distance 14, blur 24,
  black @ 0.45.

## Acceptance 验收 — `../accept/shadow.mjs`

Geometry clauses inherited from white-bg (JPEG/size, occupancy floor 0.5,
bg purity outside bbox, single component), with two shadow-mode changes:
the edge-touch rule is REPLACED by on-canvas margin ≥ 2px (shadow frames
float; the 白底图-specific rule does not apply), and the instrument reads
the project's matte as the product ground truth (mask drawn through the
layer transform — **R channel, the mask raster is opaque grayscale**).

Shadow clauses (the F8 design, settled through run #1's attribution):
| # | clause | value |
|---|---|---|
| 6 | presence 存在 | gray px below the feet ≥ 250 (gray = sat ≤ 32, lum 120–250) |
| 7 | gradient 梯度 | the band's bottom third ≥ 6 luminance lighter than its top third (fades away from the product) |
| 8 | neutrality 中性 | shadow px saturation ≤ 32 |
| 9 | containment 包容 | visible px (lum < 230) outside the subject stay within 24px of the silhouette or in the ground band below the feet |

## Run flow 执行流

Driver `TARGET=shadow FEET=760`: shared pipeline to the cleaned matte, fit
with the **feet anchored at 760 and the long-axis budget reduced by 48**
(the blur halo reaches ~32px above the subject — filling 800 clips it),
then pass1 (shadowless — keeps the cleanup's residual semantics) →
cleanup → setMask → shadow effect op → render → this instrument.
Human clauses identical to T01.

## Ladder results (2026-10-31) 战报

| material | verdict | note |
|---|---|---|
| perfume-pink-bg | PASS | the instrument's calibration material |
| headphones-yellow-bg | PASS | hole+shadow coexist (the hole stays white, shadow grounds the base) |
| sneaker-red-bg | PASS | |
| sneaker-soft-bg | PASS | cleanup auto-skipped (light bg); matte already clean |
| display-multi-object | PASS | --multi-ok product set |
| watch-gray-bg | SKIP (attributed) | source matte fails (F3/F5/F7) |
| sneaker-urban-bg | SKIP (attributed) | wrong-subject matte (F3) |

## Attribution 归因 (run #1 instrument-birth findings, all resolved in-run)

1. **Mask rasters are opaque grayscale** — the instrument initially read
   the alpha channel (255 everywhere) and saw the whole canvas as subject.
   Subject indicator = R channel.
2. **Gradient sign error** — top-third darker reads as bottom−top ≥ 6, not
   the reverse.
3. **The blur halo is legitimate falloff** — the gaussian tail reaches
   ~36px and fades through 230–250; the margin/containment clauses judge
   VISIBLE content (< 230), the faint tail is not a stray (233–234 px above
   the cap were flagged at VIS 235, invisible to the eye).
4. **Scale budget interacts with the halo** — filling the long axis with
   feet at 760 clipped the halo at the top; the budget is FEET−48.
5. **Presence floor by evidence** — 800 was a guess; the measured honest
   shadow at the working params is ~330 px (the below-feet sliver of a
   distance-14/blur-24 shadow), floor set to 250.

## Outcome 结果

**T03 CLOSED — 5 PASS / 2 attributed SKIP.** The listing now produces the
天猫 pair (white + transparent) AND the marketing shadow frame from one
shared matte pipeline.
