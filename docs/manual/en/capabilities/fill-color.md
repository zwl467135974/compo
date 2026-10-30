---
id: fill-color
kind: capability
status: done
family: draw-type
ui: 编辑 › 填充前景色 (Alt+Backspace) / 填充背景色 (Ctrl+Delete)
verify: compo probe <dir> --region 100,100,80,80
ps: Same shortcuts as Photoshop; the difference: no “content-aware” option here — that lives in Edit › Content-Aware Fill.
---
# Fill with foreground or background

## When to use it

Quick colour over a layer or selection. Faster than a brush, more direct than a shape layer.

## Three steps

1. Set the foreground or background colour
2. Build a selection first if the fill should be limited
3. Press Alt+Backspace or Ctrl+Delete

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- With no selection it fills the whole layer
- Filling a mask paints all white or all black — the layer shows or vanishes entirely

## Difference from Photoshop

Same shortcuts as Photoshop; the difference: no “content-aware” option here — that lives in Edit › Content-Aware Fill.

## Verify

```
compo probe <dir> --region 100,100,80,80
```
