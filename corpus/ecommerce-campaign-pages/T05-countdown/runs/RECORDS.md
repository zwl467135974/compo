# RECORDS — T05 countdown 倒计时 执行记录

## 2026-11-11 — materials 素材日

- The 最好-clause met IN FULL: a REAL 618 countdown poster source file
  (chinaz #240418066360, free download, no login) — zpsd3685.psd with a
  REAL layer tree (倒/计/时 text layers, "3" + "3 拷贝 2" digit layers,
  通用肌理背景, a 色相/饱和度 adjustment) + the composite as the
  acceptance reference. Registered with source URLs + SHA256SUMS.

## 2026-11-11 — run 1: standard (first render)

- Tooling shakedown before any verdict: the ops vocabulary wants HEX
  fills — hit AGAIN (the T02 run-1 lesson, now seen twice; recorded
  here as a RECURRING skill miss with the standing fix `hex()` helper).
- Verdict: **FAIL 8/10** — both digit-clause failures were instrument
  MODEL errors, and the image-by-image gate said so BEFORE anything was
  loosened (the render already read as the reference's vocabulary):
  - "ink ≥25%" modeled ink DENSITY, which is glyph-shaped (a "3" is
    ~25%, a "5" differs) — "at scale" is the ink's VERTICAL EXTENT over
    the slot (extent ≥75%), shape-agnostic;
  - the extrusion rim strips sampled the box's right/bottom edges — but
    the centered glyph never touches them; the white crescents hug the
    strokes. Re-modeled as white-px within the DECLARED offset (12px = the
    rim the design declares).

## 2026-11-11 — run 2: standard + variant — **PASS 10/10 both**

- The variant (digit 5 + purple theme) exposed one more model break the
  standard masked: the 1px AA'd grid line at alpha 0.18 shifts max-channel
  Δ22 on purple vs Δ34 on green — a fixed field-delta threshold (20)
  passed green and read 0/6 on purple. Fixed with a THEME-AGNOSTIC
  local-contrast detector (line column vs ±6px neighbors, ≥3 lum over
  ≥14 of 40 band rows) — 6/6 on both, measured before the threshold was
  declared.
- Extrusion calibrated by measurement: the real feature measures 6.9%
  (standard) / 7.1% (variant) under the declared-offset window; the
  clause declares ≥4% (half, with headroom) — the threshold follows the
  declared geometry (offset 12px ⇒ the rim), not the run's own value.
- Self-inspection: both reads carry the reference's vocabulary —
  sheared 倒计时 lockup with white extrusion, giant black digit with
  the 3D offset layers, orbit ellipse, sparkles, DAY, date strip.
  Recorded observation: at BAND scale (750×300) the 12px extrusion
  reads as a thick sticker outline rather than deep 3D — the reference's
  depth comes from its much larger glyph; a bigger offset is available
  if the owner wants more depth. Not blocking; matches module scale.

## The ladder 评级

- Standard + variant: **PASS** (typography code-drawn per the settled
  creation rule; the digit styling IS the craft point — type at scale
  with declared extrusion layers).

## Instrument lessons (fixed in-round, standing practice)

- Density thresholds are glyph-shaped — model SCALE as extent, not ink %.
- Feature measurement windows come from the DECLARED geometry (the
  offset), not from box edges.
- Theme-swap runs exist to break color-fragile detectors — the grid
  check is now local-contrast (theme-agnostic) and would have shipped
  broken for purple without the variant run.
