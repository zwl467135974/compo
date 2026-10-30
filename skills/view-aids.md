---
name: view-aids
description: Grids and guides for layout alignment; soft proof to see how CMYK will shift the colour.
---

# Grid, guides and soft proof

**UI:** 视图 › 网格 开/关 / 新建参考线… / 清除参考线；视图 › CMYK 软打样…
**Photoshop:** Same as Photoshop’s grid, guides and proof setup; the difference: soft proof is CMYK only — no RGB target or paper-colour simulation.

## When
Grids and guides for layout alignment; soft proof to see how CMYK will shift the colour.

## Steps
1. View › Grid on/off (spacing configurable)
2. New Guide, type “horizontal 200” or “vertical 320”
3. Soft proof with an ICC profile — display only

## Traps
- Grids and guides never export — they are aids only
- Soft proof changes the display, not the pixels; turn it off to return

## Verify
```
compo validate <dir>
```
