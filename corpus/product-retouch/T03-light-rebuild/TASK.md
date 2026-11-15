# T03 — 光影重建 (light/shadow reconstruction)

The direction's LAST card — the craft the occupation map flags as "to
prove": **synthesized light**. The watch cutout (the T02 matte, high
contrast bright-on-dark works cleanly) recomposed onto a LIGHT studio
field with a REBUILT lighting environment: a synthesized contact shadow
(soft dark ellipse beneath the watch — declared geometry + gradient)
and a synthesized REFLECTION (the watch duplicated, flipY, 15% opacity,
a declared fade mask pulling it toward the field with depth). Neither
exists in the raw — both are constructed, and the instrument measures
their presence, softness, and fade.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-watch-dark.jpg` (1600×1064)
- **Deliverable 交付物:** `deliverable.jpg` — 1290×1290 hero + `light-spec.json`

## Design 设计 (declared)

Light field [237,235,232]; watch matte t0.35 f1 at scale 0.72, pos
(69, 170); contact-shadow ellipse centered (645, 905) rx 430 ry 65,
radial rgba(50,48,52,0.42)→transparent (canvas asset, declared);
reflection = the photo duplicated, flipY, opacity 0.15, below the
watch, masked by a gen-drawn vertical fade (white→black over the
reflection zone) so it dies into the field with depth.

## Acceptance 验收 — `accept/light.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1290×1290 |
| 2 | field | 3 probes ≈ [237,235,232] ±8 |
| 3 | watch fingerprint ×2 | dial + bracelet vs the raw mapped, mean Δ≤10 |
| 4 | contact shadow present | the ellipse zone mean ≤ field − 18 (the soft dip exists) |
| 5 | shadow softness | a horizontal scanline across the ellipse: no adjacent-sample step > 18 (a gradient, not a pasted shape) |
| 6 | reflection present | the mirrored-dial window mean ∈ [field−40, field−6] (faint: not absent, not strong) |
| 7 | reflection fade | the window's lower half reads ≥3 luma brighter than its upper half (dies toward the field) |
| 8 | crown extent | the crown probe reads metal (from T02) |

Human clauses: the shadow reads as a CONTACT shadow (grounding the
watch, soft gradient, correct direction); the reflection reads as a
surface reflection (faint, fading) — together they read as a rebuilt
lighting environment, image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
