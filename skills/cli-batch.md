---
name: cli-batch
description: One production line over dozens or hundreds of images: scaffold, edit, render — in a single process.
---

# Pipelines: compo batch

**UI:** `compo batch <script.json>`，脚本是 [{new},{apply},{render}...]
**Photoshop:** Photoshop’s Batch with an action; the difference: the script is JSON and does not need Photoshop running.

## When
One production line over dozens or hundreds of images: scaffold, edit, render — in a single process.

## Steps
1. Write script.json with each step
2. `compo batch script.json`
3. Check each step’s output and exit code

## Traps
- A failing step stops there instead of skipping silently
- Watch memory on large runs — split into batches if needed

## Verify
```
compo validate <dir>
```
