---
id: type
kind: capability
status: done
family: draw-type
ui: 工具栏「文字」(T)，点击画布输入；选项栏调字体/字号/颜色
verify: compo validate <dir>
ps: Same as Photoshop’s type tool; the difference: **no text op** — an agent can read a TextSpec but cannot author one.
---
# Type

## When to use it

Titles, captions, layout. A text layer keeps its TextSpec and can be reopened — not a one-off raster.

## Three steps

1. Pick the type tool and click the canvas
2. Type the content and set the style in the options bar
3. Press Esc or switch tools to commit

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A text layer only rasterizes on export — it stays editable until then
- Changing the font changes line width — re-check the wrap

## Difference from Photoshop

Same as Photoshop’s type tool; the difference: **no text op** — an agent can read a TextSpec but cannot author one.

## Verify

```
compo validate <dir>
```
