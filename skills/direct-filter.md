---
name: direct-filter
description: When a filter result must be baked into pixels: blur, sharpen, noise.
---

# Direct filter

**UI:** 滤镜 › 直接滤镜…（烘进像素），选滤镜与强度
**Photoshop:** Same as Photoshop’s Filter menu; the difference: a subset of filters, with one strength slider instead of per-filter dialogs.

## When
When a filter result must be baked into pixels: blur, sharpen, noise. Not revisitable, but it can be masked.

## Steps
1. Select the layer
2. Filter › Direct Filter…
3. Pick the filter, set strength, confirm

## Traps
- Confirming bakes it — duplicate the layer first
- Strength 100 usually overshoots; start at 30–50

## Verify
```
compo probe <dir> --at 320,240
```
