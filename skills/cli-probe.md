---
name: cli-probe
description: Numbers instead of eyes: colour, coverage, subject bounds, HDR floats.
---

# Measure: compo probe

**Tool:** `compo_probe`
**UI:** `compo probe <dir> --at x,y --region x,y,w,h --subject --deep`
**Photoshop:** Photoshop has no equivalent; this is the agent’s eyes and the basis of every verify in this manual.

## When
Numbers instead of eyes: colour, coverage, subject bounds, HDR floats.

## Steps
1. Render first
2. Probe points or regions
3. Turn the expectations into assertions in CI

## Traps
- Probe reads the composite, not a single layer
- Region coordinates are document space — mind the origin

## Verify
```
compo probe <dir> --at 320,240
```
