---
id: brush
kind: capability
status: done
family: draw-type
op: strokePath
ui: 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量
verify: compo probe <dir> --at 100,20
scenario: stroke
expect: point[0].r>200;point[0].g>200;point[0].b>200
ps: Size, hardness and opacity as in Photoshop's brush; the default paint engine adds pressure size, flow, scatter, texture, smoothing, symmetry and presets.
---
# Brush

## When to use it

Add pixels, paint masks, draw freehand. On a mask it changes luminance, not colour.

## Three steps

1. Pick the brush and set size and hardness
2. Drag on the canvas
3. 0 hardness for transitions, 100 for hard edges

## Parameters

No standalone parameters — use the tool options bar or the menu value.

The brush paints through one of two engines, and every stroke leaves a record of it (since 2026-11-30 — `src/paint/hand-strokes.ts`):

- the paint engine (v2) — the default for hand painting, in the options bar as 「v2 绘画引擎」 (on unless the profile opts out): pressure size, flow, scatter, texture, smoothing, symmetry and the mixer (「v2 设置…」). It is also the engine behind strokes-as-data (`layer.strokes`, `setStrokes`), the op channel's `bake: "native"`, and the portrait line's strokes. Its record is the engine's own, replayed by the engine. While its wasm is still loading, or when it failed to load, the stroke goes through the legacy brush instead, and its record says so
- the legacy density brush — what `strokePath { tool: "brush" }` runs, and what replays the older `bake: true` / `"ts"` recipes. With 「v2 绘画引擎」 unchecked it paints every stroke. A stroke inside a selection, or under lock-alpha, is the paint engine's now too (since 2026-12-01, format 27): its record carries what it was painted under — the layer's lock, the selection in its record form — and replays as it was painted; the mixer and the canvas grain likewise. A brush or eraser stroke on a mask is the paint engine's as well (since 2026-12-02, format 28): it paints an opaque gray plane with the colour's luma (the eraser a black brush) and writes `target: "mask"` on its record. Only two kinds of stroke stay on the legacy brush when the engine is loaded: mixer or canvas grain on a mask, and a selection too large to record (over 262,144 bytes encoded). Those are `density` records, replayed exactly by the density brush
- GPU 加速 (设置 › 性能, off by default) — an explicit override: with it on, a plain brush or eraser stroke takes the legacy brush on the GPU instead of the engine; its soft edge may differ from the CPU's by 1/255, and its record says `approx`

The record says which route painted; a correction (图层 › 「提交修正…」) carries them all, and 文件 › 导出笔画记录（v2） exports the engine's.

## Traps

- Low flow builds up with every pass — count your strokes
- A stroke painted inside a selection or under lock-alpha carries both on its engine record (format 27) and replays as it was painted; a `density` record does not — a legacy stroke painted inside a selection is exact again only under the same selection
- Colour is meaningless on a mask — only luminance counts

## Difference from Photoshop

Size, hardness and opacity behave as Photoshop's brush does. On the default engine the brush also takes pressure size, flow, scatter, texture, smoothing, symmetry and presets (「v2 设置…」).

## Verify

```
compo probe <dir> --at 100,20
```
