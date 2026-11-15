# T01 — 质感分离匀肤 (the frequency-separation retouch)

The direction's FIRST card — the high-end skin retouch at the
texture-preservation standard: `frequencySeparate` splits the
portrait into 低频 (color/tone) + 高频 (detail/texture); the tonal
patches are evened with a skin-masked blur on the low ONLY; the
high rides untouched on top. The acceptance axis is TEXTURE: the
numeric texture clause (gradient-energy ratio per skin window), the
even-out clause (block-mean spread drop), and the locality clause
(outside the skin windows the deliverable ≈ the raw).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/portrait-freckles.jpg` (1600×1067)
- **Deliverable 交付物:** `deliverable.png` (LOSSLESS — the texture
  clause measures sub-pixel gradients; a second JPEG encode would eat
  ~15-20% of them and read as false texture loss) + `retouch-spec.json`

## Design 设计 (declared)

- The split: `frequencySeparate { radius: 6 }` on the base layer
  (the engine's 低频/高频 pair, the PhotoshopCAFE 8-bit convention).
- The even-out: a gaussian-blur adjustment (radius 56) inserted
  BETWEEN the low and the high, masked to the three declared skin
  windows (forehead / cheek / jaw) — the low's large tonal patches
  smooth; the high re-applies the texture.
- Skin windows (canvas coords): forehead [600,180,260,150],
  cheek [900,380,240,160], jaw [880,560,220,120]. Locality windows
  (must stay untouched): grass [30,30,180,120], grass-NE
  [1350,60,200,140], hair-SW [60,860,220,160].

## Acceptance 验收 — `accept/retouch.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×1067 |
| 2 | texture preserved | per skin window: delivered/raw gradient-energy ratio ∈ [0.85, 1.05] |
| 3 | tonal even-out | per skin window: 32px block-mean spread ≤ 0.75× the raw's |
| 4 | locality | per locality window: \|Δluma\| mean vs raw ≤3 |
| 5 | band sanity | the delivered skin-window mean luma within ±6 of the raw's (the even-out evens VARIATION, not level) |

Human clauses: the skin reads RETOUCHED-not-PLASTIC at a glance —
the freckles and pores survive, the tonal patches evened; judged
against the raw side by side (the detail-preservation ladder's
desat-preserve discipline, literal here).

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
