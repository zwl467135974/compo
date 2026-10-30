---
id: ui-button-set
kind: task
status: done
family: layers-blend
ui: 多选形状层 → 图层 › 对齐 — 顶边 / 分布 — 水平等间距
verify: compo validate <dir>
ps: Same as Photoshop’s align/distribute; the difference: no “align to canvas” — add a reference layer first.
---
# Align a button row

## When to use it

UI slices: three or more buttons must share a height, a baseline and even spacing.

## Steps

1. Select the button layers
2. Align — top
3. Distribute — horizontal spacing
4. Fix sizes with Exact Transform if needed

## Common failures

- Distribution uses bounds — shadows inflate them
- Equalize sizes before distributing, or the gaps look uneven

## Difference from Photoshop

Same as Photoshop’s align/distribute; the difference: no “align to canvas” — add a reference layer first.

## Verify

```
compo validate <dir>
```
