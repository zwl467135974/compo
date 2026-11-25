---
name: measure
description: When a look is not enough: is the skin lighter than the photo's, and by how much — inside the skin mask only? Where exactly does the edge sit? Does a line run straight? Which way do the strands go? Nearly every shape of the portrait was found by a scan of this kind, written as a throwaway script; they are asks of compo probe now.
---

# Measure: statistics, profiles, a tracked line, a direction field

**Tool:** `compo_probe`
**UI:** `视图 › 直方图`、`视图 › 信息面板`、调整图层对话框里的直方图
**Photoshop:** Photoshop's Histogram panel, the histogram behind Curves and Levels, and the Info panel; the agent gets the same numbers, plus scans the panels never had — profiles, a line tracked through the picture, a direction field.

## When
When a look is not enough: is the skin lighter than the photo's, and by how much — inside the skin mask only? Where exactly does the edge sit? Does a line run straight? Which way do the strands go? Nearly every shape of the portrait was found by a scan of this kind, written as a throwaway script; they are asks of `compo probe` now.

## Steps
1. Ask: `stats` for a rect, a mask and a reference; `profiles` for every column or row; `tracks` to follow a line; `fields` for the direction field
2. Read the numbers next to a view of the same rect (`compo_render` with the same `rect`)
3. Change the picture, ask again — the same asks on the same rect are comparable

## Traps
- Luma weighs red at 0.2126: a red-only difference of 10 is 2.1 in luma
- A reference is subtracted pixel for pixel at document resolution — move or scale the two into the same frame first
- `tracks` follows the darkest (or lightest) place in its window: a darker line crossing within the window wins — track on the layer where the wanted line is the darkest, or narrow the window
- A sample of a field whose window is less than half under the mask is left at 0; a coherence below 0.4 is noise
- Transparent pixels (alpha below 128) never count — a rect over an empty area has no statistics, not black ones

## Verify
```
compo probe <dir> --at x,y
```

A point probe beside a `stats` rect: the point's RGBA is inside the rect's min and max.
