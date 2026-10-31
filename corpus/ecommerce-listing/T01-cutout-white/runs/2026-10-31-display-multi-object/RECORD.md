# Run — 2026-10-31 — display-multi-object (T3b)

- **material 材料:** ../materials/raw/display-multi-object.jpg (sha256 a990c2d2…, T3)
- **model 模型:** u2net (clean multi-object matte on first pass)
- **executor 执行者:** agent (run-material.sh driver, MULTIOK=1)

## Op chain 算子链

```
MULTIOK=1 run-material.sh display-multi-object 1200 1800 182,164,144 45
  (scaffold → cut-subject u2net → fit → render → render-feedback cleanup
   (erased 193k mask px of the cushioned surface) → setMask
   → render -o deliverable.jpg → accept --bg-clue --multi-ok)
```

## Instrument verdict 验收结论

First verdict FAILED on bg-clue alone (28.4%): the products ARE warm-cream —
white sneakers on a warm cushioned surface — the same color-identity family
as the watch (band ≡ bg). **Undecidable by color**, exactly the case the
clause-8 caveat documents: for materials whose product wears the
background's color family, pass `--bg-max 1` (disable the fingerprint) and
let matte provenance + visual review decide.
Re-verdict with the documented exemption: **PASS** — parts 1 (the product
set is one connected composition), occ 1.0×0.695, visual check clean:
both sneakers + perfume bottle intact, surface gone, edges honest.

## Human clauses 人工条款

| clause | verdict | reason |
|---|---|---|
| no watermark/logo/text | pass | clean (brand marks are the products) |
| front-facing | pass | product set arranged as shot |
| apparel: no mannequin/hanger | n/a | footwear/accessories |
| not over-edited | pass | mask-only |
| product-only | pass | all three objects are products (a set shot) — no props |

## Attribution 归因

1. **instrument: clause 8 undecidability, second instance (documented, not
   fixed — it is unfixable by color).** Watch: band ≡ gray bg. Display set:
   cream products ≡ warm bg. When the product wears the background's color
   family, "background removed" is not decidable from the deliverable alone.
   The clause's exemption path (--bg-max 1) + provenance + visual review is
   the designed answer; this run exercised it.
2. **positive finding — the T3 multi-object scene is where u2net shines.**
   Same engine that chose pavement in T3a nailed a 3-object composition
   here. The difference is not "T1 vs T3 difficulty" — it is whether the
   scene has ONE unambiguous salient subject cluster.

## Outcome 结果

**PASS (with documented bg-clue exemption)** — the multi-object product-set
shape works end-to-end: u2net matte → render-feedback surface cleanup →
direct RGB JPEG → instrument. The display shot is the "product set" fixture
the card's --multi-ok flag was built for.
