# RECORDS — T07 theme variants 主题换肤 执行记录

## 2026-11-11 — materials 素材

- Zero new downloads: the layout carrier is T06's archived page
  (750×2134), the theme source is the campaign's own color language
  (618 red/gold → 双11 purple/blue → 年货节 crimson) declared per the
  direction card.

## 2026-11-11 — run 1: theme A (first render)

- Route: gen-theme.mjs a → color-replace strokes over the assembled
  page → theme.mjs vs the source page.
- Tooling shakedown: strokePath wants points as {x, y} OBJECTS (pairs
  refused).
- Verdict: **FAIL 1/6** — and the failures decomposed into THREE real
  findings, each probed to its mechanism:
  1. **strokePath stamps AT the points, no segment interpolation** — the
     first zigzag gave each row its two endpoints; only the two end dabs
     landed (~20% coverage everywhere, uniform). Dense points (every
     15px) are required for coverage. Engine semantics finding →
     ISSUES #5 + the Track B ledger.
  2. **The KV field is a three-stop gradient + a warm radial glow** — a
     single from-color stroke left the top band red and the glow
     untouched (patchwork). Fixed by one stroke per gradient stop; the
     glow's warm accent is DECLARED KEPT (双11 pages keep warm glow
     accents on violet fields).
  3. **Whole-band measurement windows count content into the
     denominator** — the floor-prices window read 0% because the red
     sneaker dominated it. Measurement moved to per-swap FLAT patches of
     the from-surface.

## 2026-11-11 — run 2: theme A

- Verdict still partial (nav/prices ~20-24%): the AA ring of thin glyphs
  (Chebyshev 0.3–0.5 from the from-color) sat outside tol 0.2/0.45.
  Thin-glyph zones raised to tol 0.6 (white bg sits 0.92 away — safe);
  the whites-at-geometry probes were also re-scanned (the first picks
  landed on icon/photo pixels).

## 2026-11-11 — run 3: theme A — **PASS 5/5**

- Self-inspection: the page reads 双11 coherently — violet KV field with
  the kept warm glow, gold lockup untouched, blue countdown panel with
  the black digit kept, violet coupon bodies with gold amounts, white
  tiles/icons/photos natural, violet prices/pills. One visual note: the
  coupon hit read 36% while the image looked right — the instrument's
  window denominator included the neutral field (the real share over
  chromatic px was 98.9%); denominators now count chromatic px only.

## 2026-11-11 — run 4: theme B (年货节, chained from A)

- First B run collapsed on the KV/countdown zones (res 98-100%): **a
  chained theme's from-colors must be SAMPLED FROM THE CARRIER** — A's
  hue-mode output preserves each pixel's S/L, so its actual violet
  (66,39,128) sits up to 0.45 Chebyshev away from A's DECLARED to-color
  (94,42,214); B declared the wrong family and matched nothing. Fixed by
  sampling A's deliverable at the patch windows.
- Residue measured solid-only (chroma > 60): the glyph AA ring is a
  red↔bg transition band, not a color population (the standing T02/T05
  lesson) — solid residue ≈ 0-1%.
- Verdict: **PASS 5/5**. Self-inspection: 年货节 crimson coherently;
  recorded observation: the countdown panel reads pale crimson because
  the hue-mode swap preserves luminosity BY DESIGN (A's blue was light) —
  a deeper panel would need a saturation/luminosity pass on top; honest
  ladder limit, not blocking.

## The ladder 评级

- Theme A (双11): **PASS** — hue-targeted batch swaps, surfaces swap,
  content stays.
- Theme B (年货节, chained): **PASS** — the swap pipeline composes.
- The craft point (batch recolor ops, hue-targeted swaps) ran entirely
  on the engine's own color-replace kernel — no filter fakery.

## Findings 回灌

- ISSUES #5 (engine-finding): strokePath points are discrete dab centers
  (no segment interpolation) — dense point lists required for coverage.
- The chained-theme sampling rule and the chromatic-denominator /
  solid-only-residue measurement rules are instrument lessons recorded
  here and applied as standing practice.
