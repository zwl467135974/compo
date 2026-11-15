# T02 — 前景叶幕框式合成 (foreground foliage framing)

Task card #2 of [archviz-post](../README.md) — RE-ROUTED honestly: the
tree-cutout entourage failed on the material (the dusk lake tree is
un-keyable AND the ML matte's subject extraction produced no visible
tree — both routes recorded in RECORDS). The pivot: the archviz
convention of FOREGROUND FOLIAGE FRAMING — a rain-wet leaf cluster
overlapping a frame corner at shallow DOF, the standard composition
device. The material: the leaf close-up (pexels 807598) corner region.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T01 graded scene + `materials/raw/raw-foliage-leaves.jpg`
  (1600×1200, the leaf cluster's corner region cropped as the overlay)
- **Deliverable 交付物:** `deliverable.jpg` — 1600×1064 + `entourage-spec.json`

## Design 设计 (declared)

The overlay: the leaf photo's top-left corner region (0..900, 0..700)
drawn at the scene's top-left (0, 0) at scale 1.0 with a declared radial
fade (alpha 0.9 at the corner → 0 at the 900px reach — the leaves
dissolve into the scene, no hard boundary). The scene's T01 atmosphere
register carries (the warmth/the volumetric/the mist survive under the
corner overlay).

## Acceptance 验收 — `accept/entourage.mjs <project-dir> <t01Deliverable>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×1064 |
| 2 | foliage framing | the corner window's green share (G > R+8 && G > B+8) ≥35% — the leaves present in the corner |
| 3 | fade | the overlay's inner boundary: the green share decays monotonically toward the scene center (the 3-band scan: corner > mid > inner — no hard boundary) |
| 4 | scene center untouched | the center window (the villa facade) vs the T01 deliverable mean Δ≤6 (the framing doesn't wash the subject) |
| 5 | T01 atmosphere held | the facade warmth + the volumetric shaft re-measured within T01's bands |
| 6 | T03... n/a | (this card's scope: the framing device) |

Human clauses: the foliage reads as CAMERA-FRAME FOREGROUND (the leaves
at the corner, softly fading), not as a pasted rectangle; the villa
stays the subject.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder (the honest
tree-cutout failure + this pivot).
