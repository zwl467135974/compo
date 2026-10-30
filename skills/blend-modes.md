---
name: blend-modes
description: When two layers should interact optically instead of one covering the other: texture, darkening, lightening, tinting.
---

# Blend modes

**Op:** `updateLayer`
**UI:** 图层面板顶部的混合模式下拉（24 种）
**Photoshop:** 24 modes, covering Photoshop’s common set; the difference: no Dissolve, Darker Color or Lighter Color.

## When
When two layers should interact optically instead of one covering the other: texture, darkening, lightening, tinting.

## Steps
1. Select the upper layer
2. Pick a mode
3. Dial the strength with opacity

## Traps
- A mode blends against **everything** visible below, not just the next layer
- A clipped layer blends only with its base — different behaviour

## Verify
```
compo validate <dir>
```
