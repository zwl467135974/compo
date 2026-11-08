# Run records — T01 KV ladder (2026-11-09)

Two materials through `run-kv.sh` (the defringed T02 cutouts → the KV
template → render → `accept/kv.mjs`); deliverable + verdict per directory.

## Instrument-birth findings (run #1, fixed in-run)

1. **`importImage` clobbers a same-named file** — the generator's gradient
   bg PNG was named `kv-bg.png` and the op `importImage as kv-bg` wrote its
   flat fill to the SAME path first: the gradient never rendered. The
   gradient now ships as `kv-bg-grad.png`.
2. **The shadow lives in the layer's RASTER space, at the RASTER's
   scale** — two consequences, both hit:
   - the raster needs room below the feet (the listing-T03 FEET lesson,
     same root): the subject pads 800→800×1000 and the params are
     raster-scale (50/36 raster ≈ 19/14 render px at 0.388);
   - **the angle convention is OPPOSITE to the listing T03 comment**:
     measured by A/B diff (an ops-off render diffed against ops-on):
     `angle 90` drops the shadow BELOW the subject; `−90` renders it
     ABOVE (the diff bbox sat 34px above the shoe top). Filed to
     ecommerce-listing's fix queue (T03's recorded shadows may sit
     behind their products).
3. **The shadow reads in the RED channel** — the shoe's semi edge is pale
   (its luminance matches the bg), so the probe compares R, not lum.
4. **The ink set for the gold checks = the slot's brightest quartile** —
   the glow lifts the field, and a p5+30 threshold there sweeps the glow
   into the "ink" (the hue share collapsed to 27%).

## Ladder 战报

| material | verdict | notes |
|---|---|---|
| headphones-yellow-bg | PASS 11/11 | the gold lockup (hue 85% in-band, gradient direction ✓), glow, bg bands, product presence 30%, the shadow R Δ≈20 |
| perfume-pink-bg | PASS 11/11 | same lockup; the bottle hero |

## Human clauses 人工条款

| material | verdict | reason |
|---|---|---|
| headphones-yellow-bg | pass | the 鎏金 type reads gold with the light→dark gradient; the defringed product edge clean on red; the shadow grounds the hero; the band crosses behind the date line (layering as designed) |
| perfume-pink-bg | pass | visual review at the direction gate |

## Outcome 结果

**T01 CLOSED 2026-11-09 — 2/2 PASS.** The declared-spec instrument
(kv.mjs) verifies render against the generator's declaration; the F11
agent-side rasterization pairs the gold rasters with live text specs.
