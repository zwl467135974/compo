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
   drawn at 100% over the dimmed source, with the measured palette above it.
   Drag the preview to look anywhere in the picture and double-click to come
   back; 更多参数 opens the op's other knobs (step, coherence, taper, jitter,
   shift, erode, the dark of creases)
3. 确定. A stroke layer lands above the source, carrying its recipe

As the agent, one op:
`{ "op": "fieldStrokes", "source": "photo", "id": "hair-strands", "mask": { "layer": "hair", "channel": "alpha" }, "spacing": 3.6, "bake": "native" }`.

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
- `bake`: which way to write the plan — see the first trap: `'native'` for
  the pixels the records replay to

## Traps

- **Three ways to write; two of them are the same pixels.** By default the
  plan lands as stroke records and the native paint engine replays them: it
  wants the engine built, and over 10,000 records the op is refused.
  `bake: 'native'` has that engine rasterize the plan's own records in one
  pass — no cap, no refusal, and the file is the records' file byte for byte
  (about 51,000 strokes on a 1424×1796 picture in 7 s); the layer carries a
  recipe instead of records. `bake: true` rasterizes through the shared TS
  brush engine instead — another rasterizer: where the records paint 7,396
  px at 1.5 px wide, it paints 3,844. It stays because every recipe recorded
  before 2026-11-28 re-runs through it. The editor's dialog writes the native
  bake through the engine's wasm shell, and the file it saves is the op's; it
  falls back to the TS bake only when that shell did not load, and the recipe
  says which ran
- Flat areas get no strokes: there is nothing to follow. The tone layers
  under them stay as they are
- A region with no direction at all is refused and nothing is written — lower
  `minCoherence` or raise `radius` (the dialog's 一致度 and 平均半径)
- On a soft-edged cut-out the two surfaces decode the soft edge a hair
  differently, so strokes inside it may differ. On an opaque source they
  write the same pixels
- The dialog needs a saved project — the stroke layer's pixels are a file in
  it
- **Two engines, one plan.** `compo-rs apply` carries the op too: the same
  records, and the same file for `bake: 'native'`, byte for byte
  (`scripts/rust-field-strokes-parity.mjs`; on the 1024×1434 portrait of
  `materials/human-card` 48,702 strokes write the same 2.96 MB through
  either). It refuses what it does not carry, by name: `bake: true` /
  `'ts'` — the TS brush engine is the other rasterizer — and a source, a
  `palette.from` or a mask plane the compositor would alter first (a
  transform, opacity, a mask, effects …), where the TS engine renders the
  layer and this one reads its file. The other way round, the TS op gives up
  where the mirror does not: on a 979,755-stroke plan of that portrait
  (`spacing` 1.2, `minCoherence` 0) the record file it hands the engine is
  one JSON string, longer than V8 builds (`Invalid string length`)
- `palette.bands` is 1 or more, and `palette.levels` a non-empty list of
  finite luminances — a message in both engines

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
