# Run — 2026-10-31 — perfume-pink-bg

- **material 材料:** ../materials/raw/perfume-pink-bg.jpg (sha256 364e2ff1…, T1)
- **model 模型:** u2net (CLI cut-subject)
- **executor 执行者:** agent (run-material.sh driver)

## Op chain 算子链

```
run-material.sh perfume-pink-bg 1200 900 244,125,141 60
  (scaffold → cut-subject u2net → fit bbox 490×699 scale 1.1445 → render
   → render-feedback cleanup --hue 244,125,141 --tol 60 --dilate 1 --close 3
   → setMask → final render → JPG → accept --bg-clue)
```

## Engine cross-check 引擎互证

Mask bbox 490×699 (portrait bottle, centered), cleanup residualPx 1,983 —
the matte came out clean on the first pass; no enclosed holes in this
subject, so the hole machinery stayed idle.

## Instrument verdict 验收结论

PASS on the first full driver run — parts 1, occ 0.704×1.0, bg-clue frac ≤
0.02. See verdict.json.

## Human clauses 人工条款

| clause | verdict | reason |
|---|---|---|
| no watermark/logo/text | pass | raw clean (brand label is the product itself) |
| front-facing | pass | bottle upright |
| apparel: no mannequin/hanger | n/a | cosmetics |
| not over-edited | pass | mask-only edit |

## Attribution 归因

None required — this is the control case: when ML matting fits the material,
the crystallized pipeline (driver + render-feedback cleanup + instrument)
lands in one shot. Validates the run-#1/#2 learnings did not overfit the
headphones case.

## Outcome 结果

**PASS** — first driver-native pass; T01 flow is now reproducible.
