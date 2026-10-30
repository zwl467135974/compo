---
id: project-scaffold
kind: capability
status: done
family: files
tool: compo_new
ui: agent：`compo new <dir> --width W --height H`，或 MCP `compo_new`
verify: compo new /tmp/manual-new --width 64 --height 64
ps: Photoshop’s New Document; the difference: a CLI/MCP scaffold with fewer options (no colour mode and so on).
---
# Scaffold an empty project (agent)

## When to use it

The first step of any batch job: scaffold an empty project at the right size, then add layers.

## Three steps

1. `compo new out --width 1920 --height 1080`
2. Add layers with `compo apply`
3. Confirm the structure with `compo validate`

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- An existing non-empty directory is refused, so nothing is overwritten
- Size is integer pixels — no physical units

## Difference from Photoshop

Photoshop’s New Document; the difference: a CLI/MCP scaffold with fewer options (no colour mode and so on).

## Verify

```
compo new /tmp/manual-new --width 64 --height 64
```
