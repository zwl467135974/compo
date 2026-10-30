---
id: clone-stamp
kind: capability
status: done
family: retouch
ui: 工具栏「仿制图章」(S)，Alt+点击取样，再涂抹
verify: compo probe <dir> --region 300,220,40,40
ps: Same as Photoshop’s Clone Stamp; the difference: **no agent op** — this capability is desktop-only today.
---
# Clone stamp

## When to use it

When exact pixels must be copied: removing a person, duplicating texture, extending a background. Healing blends; the stamp does not.

## Three steps

1. Alt-click to sample
2. Paint with alignment on — the source moves with the brush
3. Blend with opacity

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- With alignment off every stroke restarts at the same point — visible tiling
- Sampling across layers needs an explicit “current and below” setting

## Difference from Photoshop

Same as Photoshop’s Clone Stamp; the difference: **no agent op** — this capability is desktop-only today.

## Verify

```
compo probe <dir> --region 300,220,40,40
```
