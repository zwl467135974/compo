---
id: measure
kind: capability
status: done
family: basics
tool: compo_probe
ui: `视图 › 直方图`、`视图 › 信息面板`、调整图层对话框里的直方图
verify: compo probe <dir> --at x,y
ps: Photoshop's Histogram panel, the histogram behind Curves and Levels, and the Info panel; the agent gets the same numbers, plus scans the panels never had — profiles, a line tracked through the picture, a direction field.
---
# Measure: statistics, profiles, a tracked line, a direction field

## When to use it

When a look is not enough: is the skin lighter than the photo's, and by how much — inside the skin mask only? Where exactly does the edge sit? Does a line run straight? Which way do the strands go? Nearly every shape of the portrait was found by a scan of this kind, written as a throwaway script; they are asks of `compo probe` now.

## Three steps

1. Ask: `stats` for a rect, a mask and a reference; `profiles` for every column or row; `tracks` to follow a line; `fields` for the direction field
2. Read the numbers next to a view of the same rect (`compo_render` with the same `rect`)
3. Change the picture, ask again — the same asks on the same rect are comparable

## Parameters

- `stats` — `rect`, `layer` (this layer alone; hidden ones are fine), `mask: { layer }` (a layer's mask, or its `alpha`), `reference` (a layer subtracted from the picture: render − reference), `bins`. Answers with mean, std, min, max, p1 p5 p50 p95 p99 for luma and each channel, the share clipped to black and white, a luma histogram — and with a reference the signed and absolute difference, its rms and p95
- `profiles` — `axis: "x"`: the mean along every column of the rect; `axis: "y"`: every row; `channel` luma (default), r, g, b, a
- `tracks` — `axis`, `start` (the perpendicular coordinate where the walk starts), `from`, `to`, `window` (how far the next point may sit from the previous one), `find`: `min` a dark line, `max` a light line, `edge` the steepest step across it, `band` (averaging along the line). Answers with the smoothed line as [x, y] points, its range and its jitter
- `fields` — `rect`, `step`, `radius`: at every sample the direction along the structure (0–179°, +x towards +y) and its coherence 0–1, as rows of numbers and as an arrow map
- CLI: `compo probe <dir> --stats [x,y,w,h] --profile x,y,w,h,x|y --track axis,start,from,to,window[,min|max|edge][,band] --field [x,y,w,h[,step[,radius]]]`, with `--layer`, `--mask id[,mask|alpha]`, `--ref`, `--bins`, `--channel` qualifying the ask before them
- In the editor: `视图 › 直方图` — the composite, the active layer, or what an adjustment reads, inside the selection; `视图 › 信息面板` — position, RGB, hex, HSB, alpha, document size and depth, zoom; the Curves and Levels dialogs show the histogram of what the adjustment reads

## Traps

- Luma weighs red at 0.2126: a red-only difference of 10 is 2.1 in luma
- A reference is subtracted pixel for pixel at document resolution — move or scale the two into the same frame first
- `tracks` follows the darkest (or lightest) place in its window: a darker line crossing within the window wins — track on the layer where the wanted line is the darkest, or narrow the window
- A sample of a field whose window is less than half under the mask is left at 0; a coherence below 0.4 is noise
- Transparent pixels (alpha below 128) never count — a rect over an empty area has no statistics, not black ones

## Difference from Photoshop

The panels exist on both; the scans do not. Photoshop's Curves shows the histogram of the whole image under the adjustment — so does this one, over the layers below it.

## Verify

```
compo probe <dir> --at x,y
```

A point probe beside a `stats` rect: the point's RGBA is inside the rect's min and max.
