---
name: type
description: Titles, captions, layout.
---

# Type

**UI:** 工具栏「文字」(T)，点击画布输入；选项栏调字体/字号/颜色
**Photoshop:** Same as Photoshop’s type tool; the difference: **no text op** — an agent can read a TextSpec but cannot author one.

## When
Titles, captions, layout. A text layer keeps its TextSpec and can be reopened — not a one-off raster.

## Steps
1. Pick the type tool and click the canvas
2. Type the content and set the style in the options bar
3. Press Esc or switch tools to commit

## Traps
- A text layer only rasterizes on export — it stays editable until then
- Changing the font changes line width — re-check the wrap

## Verify
```
compo validate <dir>
```
