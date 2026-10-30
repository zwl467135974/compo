---
name: liquify
description: Push and pull form: slim a face, enlarge eyes, adjust a product curve.
---

# Liquify

**Op:** `liquify`
**UI:** 工具栏「液化（向前变形）」拖动；或 滤镜 › 液化…（网格位移场）
**Photoshop:** Same as Photoshop’s liquify; the difference: forward warp only — no bloat, pucker or twirl.

## When
Push and pull form: slim a face, enlarge eyes, adjust a product curve. Local, not global.

## Steps
1. Pick the liquify tool
2. Set brush size and pressure
3. Many small pushes, never one big one

## Traps
- Overshooting stretches the texture — undo and retry
- Pushing at the edge pulls content off the canvas

## Verify
```
compo probe <dir> --at 320,240
```
