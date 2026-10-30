---
name: portrait-swap-bg
description: E-commerce portraits, ID-photo background swaps, extracting a person before a composite.
---

# Swap a portrait background, keep the hair

**Tool:** `compo_cut_subject`
**UI:** 选择 › 选择主体 → 选区 → 图层蒙版 → 置入背景 → 拖到最底
**Photoshop:** Select and Mask + background replacement

## When
E-commerce portraits, ID-photo background swaps, extracting a person before a composite. **Not** for a subject that matches the background colour, or one that is largely translucent — draw a rough selection first in those cases.

## Traps
- **Hair turns into grey mush**: `cleanMatte` radius is too high; drop it to 1–2
- **A green/blue rim around the subject**: the original background was a solid colour and the mask edge picked it up; add `cleanMatte` or contract the mask by 1 px
- **The background covers the person**: `reorderLayer` did not take effect — check that a later `addLayer` did not push the background back to the top

## Verify
```
compo probe portrait --subject --region 0,0,160,160
```

| Signal | Expected | When it fails |
|---|---|---|
| `subject.coverage` | 0.1–0.9 | 0 = cut nothing, 1 = removed nothing |
| top-left region `coverage` | near 0 | the old background is still there |
| top-left region `mean` | new background colour ±6 | background layer is misplaced or the wrong file |
| `subject.touchesEdge` | false | subject touches the canvas — grow it first |
