---
name: raw-grade
description: The first pass on a camera raw: fix exposure and white balance before style.
---

# Grade a RAW frame

**UI:** 打开 RAW → 曝光/曲线调整层 → 导出
**Photoshop:** Photoshop does it in one Camera Raw pass; we stack adjustment layers — revisitable, but without demosaic controls.

## When
The first pass on a camera raw: fix exposure and white balance before style.

## Steps
1. Import the RAW and read the histogram
2. Fix overall exposure with an Exposure adjustment
3. Set black and white points with Curves
4. Warm or cool with Colour Balance
5. Export 16-bit or JPEG

## Traps
- Saturating before fixing exposure clips highlights
- Wrong adjustment order means reordering layers, not re-tuning

## Verify
```
compo probe <dir> --at 320,240
```
