# RECORDS — T03 文案 A/B 批 执行记录

## 2026-11-14 — run 1: FAIL 3/4 (both on variant d)

- **badge label 0.0%** — [skill] the label object passed `pos` while the
  textLayer helper reads `x`/`y`: the transform y was undefined and the
  label rendered off-canvas. Fixed (x/y fields), verified by probe: the
  white glyph extent now 563..727 × 120..149, centered in the pill.
- **caption safe zone** — [instrument] the declared ink extent
  (len×size×1.05) counts latin/digits as FULL width: the declared rect
  started at x −174 (off-canvas) while the MEASURED ink extent
  (90..1206) sat inside the safe zone the whole time. Mixed lines
  declare their own ink extent (1120, half-width mechanism commented).

## 2026-11-14 — run 2: PASS 4/4, BATCH PASS — human gate caught ONE more

- **「NEW·V3」 wrapped in the 160px label box** — the "3" dropped below
  the pill (the white-ink clause passed: glyphs present ≠ label intact).
  Fixed: boxW 220, x centered on the badge; probe confirms the label
  extent 563..727 (inside 545..745), single line. Crop-inspected.

## 2026-11-14 — run 3: **PASS 4/4, BATCH PASS + human gate PASS**

- Four DISTINCT value props over one frame — A the feature line (the
  control), B the community pull (20000+ 条轨迹), C the action-first
  (拍下来，就出发), D the release note with the NEW·V3 badge — each
  store-grade, the frame constant.

## The ladder 评级

- Batch: **PASS** — one frame, four declared caption systems, one
  pipeline invocation, per-variant verdicts + a parsed batch verdict.

## Lessons (standing practice)

- Helper/field mismatches (`pos` vs `x`/`y`) die SILENTLY when the
  missing field is optional downstream (undefined → NaN/0) — probe the
  rendered artifact, don't trust the ops JSON.
- The white-ink clause proves PRESENCE, not INTEGRITY: a wrapped label
  still counts its pixels. Crop-inspect small text devices.
- Mixed CJK/latin lines: declare the ink extent explicitly (half-width
  mechanism) — the len-based estimate over-counts.
