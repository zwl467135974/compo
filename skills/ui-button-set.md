---
name: ui-button-set
description: UI slices: three or more buttons must share a height, a baseline and even spacing.
---

# Align a button row

**UI:** 多选形状层 → 图层 › 对齐 — 顶边 / 分布 — 水平等间距
**Photoshop:** Same as Photoshop’s align/distribute; the difference: no “align to canvas” — add a reference layer first.

## When
UI slices: three or more buttons must share a height, a baseline and even spacing.

## Steps
1. Select the button layers
2. Align — top
3. Distribute — horizontal spacing
4. Fix sizes with Exact Transform if needed

## Traps
- Distribution uses bounds — shadows inflate them
- Equalize sizes before distributing, or the gaps look uneven

## Verify
```
compo validate <dir>
```
