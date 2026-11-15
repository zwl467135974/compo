# RECORDS — T03 文案阶段变体 执行记录

## 2026-11-15 — run 1: FAIL 3/3 — the badge label's placement bug

- All three phases failed the badge-label clause (1.6-2.5% vs 4%): the
  label rendered at the canvas's FAR LEFT (x 0) — the textLayer helper
  hardcoded `x: 0` while the label called with... nothing (the label
  object passed `y` only; the helper's `t.x ?? 0` semantics needed the
  caller to pass x: 410 — the chip's left edge). Fix: the helper honors
  `t.x`, the label passes x: 410 (the 260-wide centered raster then sits
  over the 410..670 chip).

## 2026-11-15 — run 2: **PASS 3/3, BATCH PASS + human gate PASS**

- The badge strip inspection: 敬请期待 (amber) / 开业中 (green) /
  返场一周 (maroon) — the labels single-line centered on their pills,
  the temporal color code reads 预告→开业→返场, the subtitles differ per
  phase. The campaign timeline reads as three moments of ONE look.

## The ladder 评级

- Phase set: **PASS** — the KV frame constant, the phase systems
  (badge/subtitle/accent) declared per phase, per-phase verdicts + a
  parsed batch verdict.

## Lessons (standing practice)

- The helper-vs-caller contract: a helper ignoring a passed field (x)
  dies silently — the label at the canvas edge was visible only in the
  crop inspection. Probe the artifact, not the ops.
- The campaign timeline = a phase COLOR CODE (amber/green/maroon) +
  per-phase copy — the color is the phase's identity device.
