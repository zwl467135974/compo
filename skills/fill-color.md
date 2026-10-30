---
name: fill-color
description: Quick colour over a layer or selection.
---

# Fill with foreground or background

**UI:** 编辑 › 填充前景色 (Alt+Backspace) / 填充背景色 (Ctrl+Delete)
**Photoshop:** Same shortcuts as Photoshop; the difference: no “content-aware” option here — that lives in Edit › Content-Aware Fill.

## When
Quick colour over a layer or selection. Faster than a brush, more direct than a shape layer.

## Steps
1. Set the foreground or background colour
2. Build a selection first if the fill should be limited
3. Press Alt+Backspace or Ctrl+Delete

## Traps
- With no selection it fills the whole layer
- Filling a mask paints all white or all black — the layer shows or vanishes entirely

## Verify
```
compo probe <dir> --region 100,100,80,80
```
