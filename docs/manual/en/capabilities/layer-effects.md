---
id: layer-effects
kind: capability
status: done
family: layers-blend
ui: 图层面板 fx 按钮 / 图层 › 图层效果
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s layer styles; the difference: some pattern-overlay and gradient-stroke combinations are unsupported and reported on import.
---
# Layer effects

## When to use it

Drop shadow, outer glow, stroke, bevel and emboss, colour/gradient overlay — the workhorse for UI assets and titles.

## Three steps

1. Select the layer and click fx
2. Tick the effects and tune each one
3. Effects ignore fill opacity — use layer opacity for overall strength

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Effects paint outside the layer rect — watch the canvas edge on export
- A bevel contour Range other than 0.5 must be set explicitly

## Difference from Photoshop

Same as Photoshop’s layer styles; the difference: some pattern-overlay and gradient-stroke combinations are unsupported and reported on import.

## Verify

```
compo probe <dir> --at 320,240
```
