---
id: text-warp
kind: capability
status: done
family: draw-type
ui: 文字工具选项栏「⌒（变形文字…）」，选样式并调弯曲/水平/垂直扭曲
verify: compo validate <dir>
ps: Same as Photoshop’s warp text; the difference: 15 preset envelopes, no custom mesh warp.
---
# Warp text

## When to use it

Bend a title along an arc, a flag or a bulge. A staple of posters and UI headlines.

## Three steps

1. Open a text session first
2. Click “⌒” in the options bar
3. Pick a style (arc, bulge, flag…) and drag bend/distortion

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A live text session is required, or the command just reports why
- Warping drops the original tracking — Photoshop flattens it too

## Difference from Photoshop

Same as Photoshop’s warp text; the difference: 15 preset envelopes, no custom mesh warp.

## Verify

```
compo validate <dir>
```
