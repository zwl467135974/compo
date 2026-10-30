---
id: lens-fix
kind: task
status: done
family: filters
op: applyLensProfile
ui: 滤镜 › 镜头配置库（lensfun）… → 选相机/镜头
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s lens correction; the difference: the database is lensfun, so coverage differs.
---
# Lens distortion and vignetting

## When to use it

Barrel distortion at the edges, corner falloff and purple fringing — fixed in one pass.

## Steps

1. Select the pixel layer
2. Open the lens profile library
3. Pick camera and lens
4. Tick distortion, vignetting, chromatic aberration

## Common failures

- A lens missing from the database must be tuned by hand
- Correction pulls the corners in — re-check the composition

## Difference from Photoshop

Same as Photoshop’s lens correction; the difference: the database is lensfun, so coverage differs.

## Verify

```
compo probe <dir> --at 320,240
```
