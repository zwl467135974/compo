---
id: direct-filter
kind: capability
status: done
family: filters
ui: 滤镜 › 直接滤镜…（烘进像素），选滤镜与强度
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Filter menu; the difference: a subset of filters, with one strength slider instead of per-filter dialogs.
---
# Direct filter

## When to use it

When a filter result must be baked into pixels: blur, sharpen, noise. Not revisitable, but it can be masked.

## Three steps

1. Select the layer
2. Filter › Direct Filter…
3. Pick the filter, set strength, confirm

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Confirming bakes it — duplicate the layer first
- Strength 100 usually overshoots; start at 30–50

## Difference from Photoshop

Same as Photoshop’s Filter menu; the difference: a subset of filters, with one strength slider instead of per-filter dialogs.

## Verify

```
compo probe <dir> --at 320,240
```
