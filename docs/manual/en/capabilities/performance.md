---
id: performance
kind: capability
status: done
family: basics
ui: 设置 › 性能（GPU 加速）…；开关「GPU 笔画加速」
verify: compo validate <dir>
ps: Same as Photoshop’s Preferences › Performance › GPU settings; the difference: one toggle, no memory/cache partitioning.
---
# Performance (GPU acceleration)

## When to use it

The toggle when big brushes or long strokes stutter: turn on WebGPU brush acceleration to move painting to the GPU.

## Three steps

1. Settings › Performance (GPU)…
2. Tick “GPU brush acceleration”
3. Reopen the project to apply

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Off by default — compatibility first, not slower
- On unsupported GPUs it falls back to CPU and can be slower

## Difference from Photoshop

Same as Photoshop’s Preferences › Performance › GPU settings; the difference: one toggle, no memory/cache partitioning.

## Verify

```
compo validate <dir>
```
