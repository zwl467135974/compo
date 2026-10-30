---
name: layer-properties
description: When a layer should fade but keep its effects, or its pixels should fade while effects stay.
---

# Opacity and fill opacity

**Op:** `updateLayer`, ` setLayerAnimation`
**UI:** 图层面板顶部的不透明度 / 填充两个滑杆；双击图层名重命名
**Photoshop:** Same as Photoshop’s opacity and fill; the difference: fill lives in the manifest so an agent can set it directly.

## When
When a layer should fade but keep its effects, or its pixels should fade while effects stay.

## Steps
1. Select the layer
2. Opacity fades everything, effects included
3. Fill fades only the pixels; shadows and glows stay

## Traps
- A fill-0 layer still paints its shadow/glow — a feature, not a bug
- Both sliders change the composite; check before exporting

## Verify
```
compo validate <dir>
```
