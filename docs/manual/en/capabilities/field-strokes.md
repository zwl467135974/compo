---
id: field-strokes
kind: capability
status: done
family: draw-type
tool: compo_apply
ops: fieldStrokes
ui: 图层 › 「顺着场铺笔触…」
verify: compo probe <dir> --at x,y
ps: Photoshop has no stroke planner — its brushes follow the hand. Here the direction is measured on the picture's own pixels, and one seed plans the same strokes every time.
---
# Strokes from a direction field

## When to use it

When a region's texture should be laid down as brush strokes that follow its
own structure — hair along its flow, cloth along the weave, strands where a
flat plate has none. The portrait's stroke round, the one that took its craft
score from 28 to 40, did this by hand on a raw canvas.

## Three steps

1. In the editor, make the picture's layer active and choose
   图层 › 「顺着场铺笔触…」
2. Pick the direction source and the region; set the spacing, the length,
   the width and the opacity, and where the colours come from. The plan is
   drawn at 100% over the dimmed source, with the measured palette above it
3. 确定. A stroke layer lands above the source, carrying its recipe

As the agent, one op:
`{ "op": "fieldStrokes", "source": "photo", "id": "hair-strands", "mask": { "layer": "hair", "channel": "alpha" }, "spacing": 3.6, "bake": true }`.

## Parameters

- `source` is read alone at document size — a hidden reference photo serves
- `mask: { layer, channel }` is the region: that layer's mask or its
  transparency. Without it the source's own opaque pixels are the region when
  it has transparent ones, else the whole canvas
- `radius` (px, default 6) averages the structure tensor: larger follows the
  big forms, smaller hugs the detail. It is measured on the region's own
  pixels only — a hard edge just outside a cut-out does not steer the strokes
- `spacing` (px, default 4) is the distance between seeds — the density
- `length` (px, default 12..30), `width` (px, default 1..2) and `opacity`
  (default 0.35..0.65), `hardness` (default 0.85): a number or `[min, max]`
- `palette` is where the colours come from: `bands` (default 5) or `levels`
  stops measured off `from` (default the source) the way tone bands measure,
  through a low-pass of `blur` (default 1) — or `colors: [[r, g, b], …]`.
  A stroke takes the stop nearest the mean luma along its own path
- `jitter` (default 6) varies the colour a little per stroke; `shift`
  (default 0.2) is the chance a stroke takes a neighbouring level
- `minCoherence` (default 0.1) is how far the field must be trusted for a
  stroke to keep going; `taper` (default 0.6) fades a stroke's ends;
  `erode` keeps the seeds off the region's edge (default half the widest
  brush + 1)
- `seed` (default 7): the same seed plans the same strokes
- `bake`: which of the two ways to write the plan — see the first trap

## Traps

- **Two ways to write, and they differ.** By default the plan lands as stroke
  records and the native paint engine replays it a stroke at a time: it wants
  the engine built, it is slow in the thousands, and over 10,000 records the
  op is refused. `bake: true` rasterizes through the shared brush engine
  instead — about 18,500 strokes in 2.3 s, no cap — and the layer carries a
  recipe rather than records. The editor always writes the bake: a browser
  page cannot replay records. A record narrows where its pressure falls, a
  baked stroke thins
- Flat areas get no strokes: there is nothing to follow. The tone layers
  under them stay as they are
- A region with no direction at all is refused and nothing is written — lower
  `minCoherence` or raise `radius`
- On a soft-edged cut-out the two surfaces decode the soft edge a hair
  differently, so strokes inside it may differ. On an opaque source they
  write the same pixels
- The dialog needs a saved project — the stroke layer's pixels are a file in
  it

## Difference from Photoshop

Photoshop has no stroke planner: its brushes follow the hand, and a
"painterly" look is filters over the photo's own pixels. Here the direction
is a measurement of the picture, the strokes are planned from it and seeded,
and the layer says what made it.

## Verify

```
compo probe <dir> --at x,y
```

`compo probe <dir> --field x,y,w,h` shows the flow the strokes follow — the
same direction field the op plans along, as arrows and numbers.
