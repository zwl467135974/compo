---
name: exposure
description: Rescuing an over- or under-exposed frame in stops — more direct than curves.
---

# Exposure

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 曝光
**Photoshop:** Same as Photoshop’s Exposure; the difference: offset and gamma live in the same panel, as in PS.

## When
Rescuing an over- or under-exposed frame in stops — more direct than curves.

## Steps
1. Add an Exposure adjustment
2. Drag exposure in stops, -10..10
3. Use offset/gamma for the black point if needed

## Traps
- Exposure multiplies linearly; highlights clip first
- Mask it to the subject instead of the whole frame

## Verify
```
compo probe <dir> --at 320,240
```
