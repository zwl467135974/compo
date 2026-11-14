# T01 — 磨皮配方 (skin-soften recipe)

Task card #1 of [wedding-studio](../README.md) — the craft-judgment
direction's opener, and the concrete form of the aesthetic-instrument
thesis: **softening is judged on the smooth-vs-plastic axis**, and that
axis becomes declared measured bands. The recipe: PS Frequency
Separation (the engine's `frequencySeparate` — LOW blurred copy + HIGH
Linear-Light texture) + a masked gaussian adjustment smoothing the low
UNDER the skin mask; the high re-adds texture untouched.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-groom.jpg` (1600×2275 — visible
  skin + beard texture, the stress test)
- **Deliverable 交付物:** `deliverable.jpg` + `soften-spec.json`

## Design 设计 (declared)

`frequencySeparate radius 10` → a gaussian-blur r14 adjustment layer
masked to the declared skin windows (forehead 600,395,200,95 · cheeks
555,555,135,115 + 735,555,135,115 · nose 660,520,90,80), inserted
between LOW and HIGH. The recipe's numbers are declared at
soften-spec.json; the instrument reads them.

## Acceptance 验收 — `accept/soften.mjs <project-dir>`

Energy = mean |px − boxBlur3(px)| per window (the high-frequency proxy),
each window measured BEFORE (the raw) vs AFTER (the deliverable):

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×2275 |
| 2 | skin smoothing | AFTER energy ∈ [0.30, 0.75] × BEFORE per skin window — smoothed but not plastic |
| 3 | texture retention | beard/hair/eyebrow windows AFTER ≥ 0.85 × BEFORE — the texture survives |
| 4 | tone untouched | skin mean-luma delta ≤ ±3 |
| 5 | mask precision | a declared non-skin bg window Δ ≤ 2 (nothing changed outside the mask) |
| 6 | reconstruction | an UNMASKED texture window's delta ≤ 6 (the Linear-Light pair reconstructs by construction — measured, not assumed) |

Human clauses: the skin reads SOFTER not smeared (pores gone, edges
intact); the beard/hair crisp; no waxy plastic look — image by image
against the raw.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
