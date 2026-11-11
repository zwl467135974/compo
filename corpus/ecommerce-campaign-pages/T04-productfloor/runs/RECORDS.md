# RECORDS — T04 product floor 商品楼层 执行记录

## 2026-11-11 — materials 素材 (autonomous round)

- Zero new downloads needed: the four cutouts reuse the listing
  direction's REGISTERED Doubao-route transparents (2026-11-08 runs —
  the latest route; headphones/perfume/watch/sneaker-red + the variant's
  sneaker-urban), per this direction's materials plan. The structural
  reference (tmall-store-floors.png) was already registered 2026-11-09.

## 2026-11-11 — run 1: standard floor (first render)

- Route: gen-floor.mjs → apply → render → accept/floor.mjs
- Tooling shakedown on the way (both fixed before any verdict reading):
  a wrong relative level in the LISTING path (tools→card→direction→
  corpus needs three ups), and the instrument referencing spec.badge
  which the generator never declared (the pill red now IS declared in
  floor-spec.json).
- Verdict: **FAIL 10/12** — two clause findings, both fixed honestly:
  - card corners: the r16 arc leaves (5,5) probes 0.4px INSIDE the card
    (T03's r14 happened to clear at (4,4)) — probes moved to 3px-in;
  - badge t2 read 0%: the hue predicate hard-coded the red/orange
    families while the DECLARED badge is GREEN (NEW) — the band now
    derives from the declared color (±25°, cyclic).
- Then still failing: the corner probes read badge-red (212,15,30) —
  the corner badge legitimately COVERS the card corner in real floors;
  the clause now skips corners inside declared overlay boxes (spec-aware).

## 2026-11-11 — run 2: standard + variant — **PASS 12/12 both**

- The variant run (same module template, different slots: watch ¥1099
  爆款 / perfume ¥399 NEW / urban sneaker ¥349 直降 / headphones ¥259
  HOT) proves the templating claim — same anatomy, new copy, instrument
  green.
- Image-by-image inspection caught a REAL layout defect both runs
  shipped: the 券后 sub text sat at x+150 and COLLIDED with the big
  price figure (¥1299 at 44px reaches ~x+200). Fixed (sub → x+215),
  re-rendered, both re-passed 12/12 and re-inspected clean.

## Accepted, recorded 接受并记录

- The watch cutout renders small in its card: the listing cutouts carry
  their own raster padding; fit-height keeps the library's consistent
  scale — real floors accept the asset's own margins.

## The ladder 评级

- Standard + variant: **PASS** (real registered cutouts — 细节保留:
  real pixels reused intact; price/badge/pill layer = engine-templated
  module anatomy declared per slot).

## Instrument lessons (fixed in-round)

- Corner probes must be computed from the DECLARED radius (an r14 habit
  silently breaks at r16 — the probe point crossed the arc).
- Hue predicates must derive from the DECLARED color, never hard-coded
  families (the green NEW badge read 0% under a red-family band).
- Spec-aware skips: a corner covered by a declared overlay is explained
  by the declaration — probe the corners the declaration leaves visible.
