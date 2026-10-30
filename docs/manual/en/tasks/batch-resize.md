---
id: batch-resize
kind: task
status: done
family: batch
tool: compo_apply
ui: `compo batch script.json`：new → apply（importImage/文字）→ render
verify: compo validate <dir>
ps: Photoshop’s Image Processor plus an action; the difference: the script is JSON and lives in version control.
---
# Batch resize and watermark

## When to use it

Dozens of images at one size with one corner mark — a single command.

## Steps

1. Write script.json with one step group per image
2. `compo batch script.json`
3. Probe three at random
4. Re-run the failing one alone

## Common failures

- Memory grows with concurrency — run in batches
- Sources differ in size, so the scale factor is per image

## Difference from Photoshop

Photoshop’s Image Processor plus an action; the difference: the script is JSON and lives in version control.

## Verify

```
compo validate <dir>
```
