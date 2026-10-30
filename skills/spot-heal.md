---
name: spot-heal
description: Blemishes, dust, small scratches — one click, no source sampling.
---

# Spot healing

**Op:** `heal`
**UI:** 工具栏「斑点修复」(Shift+J)，在瑕疵上点或拖
**Photoshop:** Same as Photoshop’s Spot Healing Brush; the difference: three explicit modes (create texture / proximity match / content-aware) where PS is implicit.

## When
Blemishes, dust, small scratches — one click, no source sampling.

## Steps
1. Pick Spot Healing
2. Click the blemish (or drag across a line)
3. Undo and retry with another mode if it smears

## Traps
- It smears across strong edges (a face outline)
- Large damage belongs to the healing brush or content-aware fill

## Verify
```
compo probe <dir> --region 300,220,40,40
```
