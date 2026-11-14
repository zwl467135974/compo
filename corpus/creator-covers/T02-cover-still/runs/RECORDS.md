# RECORDS — T02 全幅剧照封面 执行记录

## 2026-11-14 — material

- raw-still-hikers.jpg registered (pexels 1365425, hikers on a volcanic
  ridge) — the documentary "episode still" the archetype needs; a second
  candidate (snow-summit moon) was dropped as redundant with T03's
  registered mountain-lake.

## 2026-11-14 — run 1: FAIL 5/8

- **fingerprints ratio 1.00** — [software → ISSUES #13] the adjustment
  layer written as `adjustment: { type, params: { exposure } }` (nested)
  VALIDATED clean and applied NOTHING — the flat schema (`{ type,
  exposure }`) silently ignored the unknown `params` key. A silent no-op
  adjustment: reads clean, renders unadjusted; caught only because the
  fingerprint band compared the deliverable to the raw. Fixed to flat
  params.
- **safe zone 6815 bright px** — [instrument defect] the pixel scan
  cannot exclude the photo's OWN bright sky on a full-bleed design (the
  un-darkened haze >210 everywhere). Re-declared as the honest
  instrument for this design: the declared text boxes all sit ≥80px
  inside (geometry). TASK.md updated in the same commit.

## 2026-11-14 — run 2: **PASS 8/8**

- exposure applied (ridge ratio 0.74, slope 0.70 — inside the declared
  [0.40, 0.85] band); numeral presence 31.7%, translucency 13.8% (the
  photo shows through — a sticker would fail at >40% hot); title ink
  32.8%; subtitle 13.4%.
- Image inspection vs ref-game-walkthrough: the still dominates (crop
  frames the ridge, hikers unobstructed); the giant 「3」 reads as a
  layer of the photo over the sky/ridge; 绝壁登顶 rides the right slope
  at thumbnail-readable size; 全程实录 · 第三期 completes the lockup.
  Text-right/subjects-left serves this photo (the archetype mirrored —
  same craft). **Human gate PASS.**

## The ladder 评级

- Cover: **PASS** — full-bleed crop + camera-raw adjustment layer +
  engine text layers (translucent numeral via layer opacity, shadowed
  title), every clause at its real threshold.

## Lessons (standing practice)

- Adjustment layers take FLAT params (`{ type: "camera-raw", exposure }`)
  — a nested object silently no-ops (ISSUES #13): the fingerprint-band
  clause is what caught it; always pair an adjustment with a measured
  before/after clause.
- On full-bleed designs the safe-zone clause is GEOMETRY (declared text
  boxes), not a pixel scan — the photo itself owns the margins.
