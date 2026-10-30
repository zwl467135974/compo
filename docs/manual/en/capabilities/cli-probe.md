---
id: cli-probe
kind: capability
status: done
family: batch
tool: compo_probe
ui: `compo probe <dir> --at x,y --region x,y,w,h --subject --deep`
verify: compo probe <dir> --at 320,240
ps: Photoshop has no equivalent; this is the agent’s eyes and the basis of every verify in this manual.
---
# Measure: compo probe

## When to use it

Numbers instead of eyes: colour, coverage, subject bounds, HDR floats.

## Three steps

1. Render first
2. Probe points or regions
3. Turn the expectations into assertions in CI

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Probe reads the composite, not a single layer
- Region coordinates are document space — mind the origin

## Difference from Photoshop

Photoshop has no equivalent; this is the agent’s eyes and the basis of every verify in this manual.

## Verify

```
compo probe <dir> --at 320,240
```
