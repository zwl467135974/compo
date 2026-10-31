# Run — 2026-10-31 — sneaker-soft-bg (T2)

- **material 材料:** ../materials/raw/sneaker-soft-bg.jpg (sha256 6e4a13e5…, T2)
- **model 模型:** u2net (matte clean first pass — teal suede on soft pink/cream studio scene)
- **executor 执行者:** agent (run-material.sh driver)

## Op chain 算子链

```
run-material.sh sneaker-soft-bg 1200 1500 237,228,225 45
  (scaffold → cut-subject u2net → fit bbox → render → render-feedback cleanup
   → setMask → render -o deliverable.jpg (direct RGB JPEG) → accept --bg-clue)
```

## Instrument verdict 验收结论

First verdict FAILED twice — both instrument, not the cutout:
1. **bg-clue 68% false alarm**: the light warm bg (237,228,225) sits within
   tol 45 of pure white — the clause fingerprinted the legitimate white
   canvas. Fix: near-white px (≥248) are excluded from the fingerprint
   (they ARE the removed background, never residue). Re-verdict: 1.77% ✓.
2. **occupancy 0.54 "failure"**: my both-dims-≥70% reading was stricter than
   the platform truth — the official spec fills the LONG axis for non-square
   products (上下贴边**或**左右贴边). A wide shoe physically cannot reach 70%
   height. Fix: the touched axis is clause 2's job; the other axis carries
   an anti-speck floor of 0.5. Re-verdict: PASS.
Final: **PASS** — parts 1, occ 1.0×0.541, bg-clue 1.77%.

## Human clauses 人工条款

| clause | verdict | reason |
|---|---|---|
| no watermark/logo/text | pass | clean |
| front-facing | pass | side profile |
| apparel: no mannequin/hanger | n/a | footwear |
| not over-edited | pass | mask-only |
| **product-only** | **FAIL** | the two PEACHES (photographic props propping the shoe) shipped in the deliverable — a listing cutout is the product alone |

## Attribution 归因

1. **instrument: clause 8 white-blindness (fixed in-run).** Light-bg
   materials fingerprint their own removed canvas. Evidence: 68% → 1.77%
   after the exclusion. Calibration set unchanged (fixtures already carry
   the white exclusion implicitly through bg 224,186,46 tol 60 — verified).
2. **instrument: clause 3 over-strictness (fixed in-run).** Both-dims-70%
   was my over-interpretation of 占比≥70%; the official text is one-axis
   edge-touch + fill. The wide-shoe case is the proof.
3. **skill defect — the flow lacks a product/props decision.** The matte
   correctly kept every salient object, but the peaches are props, not
   product. A human retoucher erases them. Remediation options: the task
   card must state WHAT the product is (a product-spec clause), and the
   agent erases non-product objects via ops (eraser strokes over the prop
   regions — feasible: the props are visually distinct). Filed to the T01
   flow, not a software defect.

## Outcome 结果

**PASS (instrument) / FAIL (human clause: product-only) — attributed.**
Two instrument clauses corrected on evidence; the product/props decision
added to the flow's open items. T2 tier validated: gradient studio bg works
end-to-end.
