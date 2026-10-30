---
id: blend-modes
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层面板顶部的混合模式下拉（24 种）
verify: compo validate <dir>
ps: 24 modes, covering Photoshop’s common set; the difference: no Dissolve, Darker Color or Lighter Color.
---
# Blend modes

## When to use it

When two layers should interact optically instead of one covering the other: texture, darkening, lightening, tinting.

## Three steps

1. Select the upper layer
2. Pick a mode
3. Dial the strength with opacity

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A mode blends against **everything** visible below, not just the next layer
- A clipped layer blends only with its base — different behaviour

## Difference from Photoshop

24 modes, covering Photoshop’s common set; the difference: no Dissolve, Darker Color or Lighter Color.

## Verify

```
compo validate <dir>
```
