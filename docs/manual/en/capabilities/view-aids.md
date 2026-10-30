---
id: view-aids
kind: capability
status: done
family: basics
ui: 视图 › 网格 开/关 / 新建参考线… / 清除参考线；视图 › CMYK 软打样…
verify: compo validate <dir>
ps: Same as Photoshop’s grid, guides and proof setup; the difference: soft proof is CMYK only — no RGB target or paper-colour simulation.
---
# Grid, guides and soft proof

## When to use it

Grids and guides for layout alignment; soft proof to see how CMYK will shift the colour.

## Three steps

1. View › Grid on/off (spacing configurable)
2. New Guide, type “horizontal 200” or “vertical 320”
3. Soft proof with an ICC profile — display only

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Grids and guides never export — they are aids only
- Soft proof changes the display, not the pixels; turn it off to return

## Difference from Photoshop

Same as Photoshop’s grid, guides and proof setup; the difference: soft proof is CMYK only — no RGB target or paper-colour simulation.

## Verify

```
compo validate <dir>
```
