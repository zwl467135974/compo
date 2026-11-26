---
name: field-strokes
description: When a region's texture should be laid down as brush strokes that follow its own structure — hair along its flow, cloth along the weave, strands where a flat plate has none.
---

# Strokes from a direction field

**Tool:** `compo_apply`
**Op:** `fieldStrokes`
**UI:** 图层 › 「顺着场铺笔触…」
**Photoshop:** Photoshop has no stroke planner — its brushes follow the hand. Here the direction is measured on the picture's own pixels, and one seed plans the same strokes every time.

## When
When a region's texture should be laid down as brush strokes that follow its own structure — hair along its flow, cloth along the weave, strands where a flat plate has none. The portrait's stroke round, the one that took its craft score from 28 to 40, did this by hand on a raw canvas.

## Steps
1. In the editor, make the picture's layer active and choose 图层 › 「顺着场铺笔触…」
2. Pick the direction source and the region; set the spacing, the length, the width and the opacity, and where the colours come from. The plan is drawn at 100% over the dimmed source, with the measured palette above it
3. 确定. A stroke layer lands above the source, carrying its recipe As the agent, one op: `{ "op": "fieldStrokes", "source": "photo", "id": "hair-strands", "mask": { "layer": "hair", "channel": "alpha" }, "spacing": 3.6, "bake": true }`.

## Traps
- **Two ways to write, and they differ.** By default the plan lands as stroke records and the native paint engine replays it a stroke at a time: it wants the engine built, it is slow in the thousands, and over 10,000 records the op is refused. `bake: true` rasterizes through the shared brush engine instead — about 18,500 strokes in 2.3 s, no cap — and the layer carries a recipe rather than records. The editor always writes the bake: a browser page cannot replay records. A record narrows where its pressure falls, a baked stroke thins
- Flat areas get no strokes: there is nothing to follow. The tone layers under them stay as they are
- A region with no direction at all is refused and nothing is written — lower `minCoherence` or raise `radius`
- On a soft-edged cut-out the two surfaces decode the soft edge a hair differently, so strokes inside it may differ. On an opaque source they write the same pixels
- The dialog needs a saved project — the stroke layer's pixels are a file in it

## Verify
```
compo probe <dir> --at x,y
```

`compo probe <dir> --field x,y,w,h` shows the flow the strokes follow — the
same direction field the op plans along, as arrows and numbers.
