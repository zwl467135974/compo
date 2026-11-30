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
ps: Same as Photoshop’s brush; the difference: no preset library or pressure curve — size, hardness and opacity only.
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

Three routes paint a stroke, and every one of them leaves a record of it (since 2026-11-30 — `src/paint/hand-strokes.ts`):

- the default — the shared density brush: what `strokePath { tool: "brush" }` runs, and what replays legacy `bake: true` / `"ts"` recipes. The portrait line (`fieldStrokes`, `portraitDetail`) now bakes through the v2 paint engine with `bake: "native"` on the agent's side and in 图层 › 「手绘肖像…」 alike. Its record is a `density` record, replayed exactly by the density brush
- GPU 加速 (设置 › 性能, off by default) — the same brush on the GPU; its soft edge may differ from the CPU's by 1/255, and its record says `approx`
- the v2 paint engine (设置 › v2 笔刷, experimental) — Photoshop-style dynamics: pressure size, flow, scatter, texture and the mixer. It is the engine behind strokes-as-data (`layer.strokes`, `setStrokes`), the op channel's `bake: "native"`, and the portrait line's stroke bake. Its record is the engine's own, replayed by the engine

The record says which route painted; a correction (图层 › 「提交修正…」) carries them all, and 文件 › 导出笔画记录（v2） exports the engine's.

## Traps

- Low flow builds up with every pass — count your strokes
- A brush stroke painted inside a selection is exact again only under the same selection
- Colour is meaningless on a mask — only luminance counts

## Difference from Photoshop

Same as Photoshop’s brush; the difference: no preset library or pressure curve — size, hardness and opacity only.

## Verify

```
compo probe <dir> --at 100,20
```
