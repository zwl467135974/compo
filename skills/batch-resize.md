---
name: batch-resize
description: Dozens of images at one size with one corner mark — a single command.
---

# Batch resize and watermark

**Tool:** `compo_apply`
**UI:** `compo batch script.json`：new → apply（importImage/文字）→ render
**Photoshop:** Photoshop’s Image Processor plus an action; the difference: the script is JSON and lives in version control.

## When
Dozens of images at one size with one corner mark — a single command.

## Steps
1. Write script.json with one step group per image
2. `compo batch script.json`
3. Probe three at random
4. Re-run the failing one alone

## Traps
- Memory grows with concurrency — run in batches
- Sources differ in size, so the scale factor is per image

## Verify
```
compo validate <dir>
```
