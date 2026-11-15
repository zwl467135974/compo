# T02 — 双光源重塑 (dodge & burn light sculpting)

The direction's SECOND card — the light sculpt: white/black soft
airbrush strokes on a soft-light paint layer, painted through the
NATIVE brush engine (`strokePath { brush, points, seed }` — the
engine-rs ink model, exercised WITH its op per the standing rule).
The cheekbone and forehead dodge lighter, the under-cheekbone and
chin shadows deepen; everything outside the declared windows stays
put; the texture survives the sculpt. The deliverable is LOSSLESS
PNG (T01's encoding-asymmetry lesson).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/portrait-freckles.jpg` (1600×1067)
- **Deliverable 交付物:** `deliverable.png` (lossless) +
  `db-spec.json`

## Design 设计 (declared)

- The paint layer: a transparent 1600×1067 canvas at blendMode
  `soft-light` over the raw; the native airbrush strokes paint it —
  dodge: white [255,255,255,1], burn: black [0,0,0,1]; brush
  `{ size: 230, hardness: 0, spacing: 0.08, flow: 0.12, opacity: 0.35 }` (normalized 0..1 — percent-style integers clamp silently to full strength),
  2–3 crossing passes per window, seed-pinned (deterministic).
- Dodge windows (canvas coords): forehead [640,140,240,110],
  cheekbone [960,340,200,110]. Burn windows: under-cheek
  [930,560,180,90], chin [700,700,180,90]. Neutral (must stay put):
  grassNE [1350,60,180,120], grassSW [30,30,160,110].
- Pipeline honesty: the strokes render ONLY through the native engine
  (the TS apply refuses brush strokes loudly) — the run applies and
  renders through `compo-rs`.

## Acceptance 验收 — `accept/db.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×1067 |
| 2 | dodge effect | dLuma vs raw ≥ +10 per dodge window |
| 3 | burn effect | dLuma vs raw ≤ −10 per burn window |
| 4 | neutral | \|Δluma\| mean ≤3 per neutral window |
| 5 | texture survives | gradient-energy ratio (delivered/raw): dodge windows ∈ [0.7, 1.1], burn windows ∈ [0.7, 1.18] — the soft-light curve intrinsically amplifies micro-contrast where it darkens (declared, not a defect; the defect classes stay <0.7 plastic and ≫1.1 stroke-edge injection) |

Human clauses: the face reads SCULPTED at a glance — the cheekbone
lightened, the shadow deepened, nothing waxy; judged against the raw
side by side.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
