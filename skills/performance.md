---
name: performance
description: The toggle when big brushes or long strokes stutter: turn on WebGPU brush acceleration to move painting to the GPU.
---

# Performance (GPU acceleration)

**UI:** 设置 › 性能（GPU 加速）…；开关「GPU 笔画加速」
**Photoshop:** Same as Photoshop’s Preferences › Performance › GPU settings; the difference: one toggle, no memory/cache partitioning.

## When
The toggle when big brushes or long strokes stutter: turn on WebGPU brush acceleration to move painting to the GPU.

## Steps
1. Settings › Performance (GPU)…
2. Tick “GPU brush acceleration”
3. Reopen the project to apply

## Traps
- Off by default — compatibility first, not slower
- On unsupported GPUs it falls back to CPU and can be slower

## Verify
```
compo validate <dir>
```
