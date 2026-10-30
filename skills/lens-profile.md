---
name: lens-profile
description: Fix barrel/pincushion distortion, vignetting and chromatic aberration from a real lens database — not by hand.
---

# Lens correction (lensfun)

**Op:** `applyLensProfile`
**UI:** 滤镜 › 镜头配置库（lensfun）…，选相机/镜头后应用
**Photoshop:** Same as Photoshop’s lens correction; the difference: it uses the lensfun database, so coverage differs from Adobe’s.

## When
Fix barrel/pincushion distortion, vignetting and chromatic aberration from a real lens database — not by hand.

## Steps
1. Select the pixel layer
2. Filter › Lens Profile Library
3. Pick camera and lens, tick the corrections

## Traps
- Correction crops the edges — check the canvas afterwards
- Phone lenses are often missing from the database; fall back to manual

## Verify
```
compo probe <dir> --at 320,240
```
