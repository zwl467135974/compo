---
name: project-scaffold
description: The first step of any batch job: scaffold an empty project at the right size, then add layers.
---

# Scaffold an empty project (agent)

**Tool:** `compo_new`
**UI:** agent：`compo new <dir> --width W --height H`，或 MCP `compo_new`
**Photoshop:** Photoshop’s New Document; the difference: a CLI/MCP scaffold with fewer options (no colour mode and so on).

## When
The first step of any batch job: scaffold an empty project at the right size, then add layers.

## Steps
1. `compo new out --width 1920 --height 1080`
2. Add layers with `compo apply`
3. Confirm the structure with `compo validate`

## Traps
- An existing non-empty directory is refused, so nothing is overwritten
- Size is integer pixels — no physical units

## Verify
```
compo new /tmp/manual-new --width 64 --height 64
```
