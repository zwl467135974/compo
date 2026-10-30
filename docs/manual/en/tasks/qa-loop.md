---
id: qa-loop
kind: task
status: done
family: batch
tool: compo_probe
ui: `compo render` → `compo probe` → `compo apply` → 再 probe
verify: compo probe <dir> --at 320,240
ps: Photoshop has no programmable acceptance; the difference: this is what lets an agent deliver on its own.
---
# Render, probe, correct

## When to use it

Let an agent accept its own work: every change is confirmed by numbers, not by “looks right”.

## Steps

1. Pin 3–5 stable probe points
2. Render, probe, record the numbers
3. Apply a correction for the delta
4. Probe again until inside tolerance

## Common failures

- Probe points move with the canvas — redefine them after a resize
- Too tight a tolerance never converges; start at ±2/255

## Difference from Photoshop

Photoshop has no programmable acceptance; the difference: this is what lets an agent deliver on its own.

## Verify

```
compo probe <dir> --at 320,240
```
