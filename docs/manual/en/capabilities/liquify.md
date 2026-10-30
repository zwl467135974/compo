---
id: liquify
kind: capability
status: done
family: filters
op: liquify
ui: 工具栏「液化（向前变形）」拖动；或 滤镜 › 液化…（网格位移场）
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s liquify; the difference: forward warp only — no bloat, pucker or twirl.
---
# Liquify

## When to use it

Push and pull form: slim a face, enlarge eyes, adjust a product curve. Local, not global.

## Three steps

1. Pick the liquify tool
2. Set brush size and pressure
3. Many small pushes, never one big one

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Overshooting stretches the texture — undo and retry
- Pushing at the edge pulls content off the canvas

## Difference from Photoshop

Same as Photoshop’s liquify; the difference: forward warp only — no bloat, pucker or twirl.

## Verify

```
compo probe <dir> --at 320,240
```
