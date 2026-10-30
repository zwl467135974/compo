---
id: layer-properties
kind: capability
status: done
family: layers-blend
ops: updateLayer, setLayerAnimation
ui: 图层面板顶部的不透明度 / 填充两个滑杆；双击图层名重命名
verify: compo validate <dir>
ps: Same as Photoshop’s opacity and fill; the difference: fill lives in the manifest so an agent can set it directly.
---
# Opacity and fill opacity

## When to use it

When a layer should fade but keep its effects, or its pixels should fade while effects stay.

## Three steps

1. Select the layer
2. Opacity fades everything, effects included
3. Fill fades only the pixels; shadows and glows stay

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A fill-0 layer still paints its shadow/glow — a feature, not a bug
- Both sliders change the composite; check before exporting

## Difference from Photoshop

Same as Photoshop’s opacity and fill; the difference: fill lives in the manifest so an agent can set it directly.

## Verify

```
compo validate <dir>
```
