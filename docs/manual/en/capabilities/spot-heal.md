---
id: spot-heal
kind: capability
status: done
family: retouch
op: heal
ui: 工具栏「斑点修复」(Shift+J)，在瑕疵上点或拖
verify: compo probe <dir> --region 300,220,40,40
ps: Same as Photoshop’s Spot Healing Brush; the difference: three explicit modes (create texture / proximity match / content-aware) where PS is implicit.
---
# Spot healing

## When to use it

Blemishes, dust, small scratches — one click, no source sampling.

## Three steps

1. Pick Spot Healing
2. Click the blemish (or drag across a line)
3. Undo and retry with another mode if it smears

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- It smears across strong edges (a face outline)
- Large damage belongs to the healing brush or content-aware fill

## Difference from Photoshop

Same as Photoshop’s Spot Healing Brush; the difference: three explicit modes (create texture / proximity match / content-aware) where PS is implicit.

## Verify

```
compo probe <dir> --region 300,220,40,40
```
