---
id: cli-batch
kind: capability
status: done
family: batch
ui: `compo batch <script.json>`，脚本是 [{new},{apply},{render}...]
verify: compo validate <dir>
ps: Photoshop’s Batch with an action; the difference: the script is JSON and does not need Photoshop running.
---
# Pipelines: compo batch

## When to use it

One production line over dozens or hundreds of images: scaffold, edit, render — in a single process.

## Three steps

1. Write script.json with each step
2. `compo batch script.json`
3. Check each step’s output and exit code

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A failing step stops there instead of skipping silently
- Watch memory on large runs — split into batches if needed

## Difference from Photoshop

Photoshop’s Batch with an action; the difference: the script is JSON and does not need Photoshop running.

## Verify

```
compo validate <dir>
```
