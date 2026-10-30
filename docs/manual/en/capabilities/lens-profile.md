---
id: lens-profile
kind: capability
status: done
family: filters
op: applyLensProfile
ui: 滤镜 › 镜头配置库（lensfun）…，选相机/镜头后应用
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s lens correction; the difference: it uses the lensfun database, so coverage differs from Adobe’s.
---
# Lens correction (lensfun)

## When to use it

Fix barrel/pincushion distortion, vignetting and chromatic aberration from a real lens database — not by hand.

## Three steps

1. Select the pixel layer
2. Filter › Lens Profile Library
3. Pick camera and lens, tick the corrections

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Correction crops the edges — check the canvas afterwards
- Phone lenses are often missing from the database; fall back to manual

## Difference from Photoshop

Same as Photoshop’s lens correction; the difference: it uses the lensfun database, so coverage differs from Adobe’s.

## Verify

```
compo probe <dir> --at 320,240
```
