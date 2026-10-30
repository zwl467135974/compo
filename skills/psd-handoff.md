---
name: psd-handoff
description: A PSD from a colleague or vendor: keep editing it instead of receiving a flat image.
---

# Take over a PSD

**UI:** 文件 › 导入图像… 选 PSD → 看转换报告 → 继续编辑
**Photoshop:** Same as Photoshop’s Open; the difference: import appends, and the composite becomes its own anchor layer shown by default.

## When
A PSD from a colleague or vendor: keep editing it instead of receiving a flat image.

## Steps
1. Import the PSD and read the conversion report
2. Check that groups, masks and adjustments survived
3. Rebuild missing effects with layer effects
4. Save As a project folder

## Traps
- A few effects such as pattern overlay are dropped — the report says so
- Missing fonts fall back to system fonts; check the layout

## Verify
```
compo validate <dir>
```
