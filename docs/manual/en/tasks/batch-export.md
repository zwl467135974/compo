---
id: batch-export
kind: task
status: done
family: files
ui: 文件 › 导出… 选缩放 100/200/50/25%；或 `compo batch`
verify: compo render <dir> -o /tmp/manual-1x.png
ps: Photoshop uses Export As or Image Processor; the difference: our batch is a script and needs no Photoshop process.
---
# Multi-size export

## When to use it

One asset, several sizes: store images, thumbnails, 2x slices.

## Steps

1. Make sure the canvas is the largest size
2. Export at 100%, then 50% and 25%
3. For volume, write a batch script
4. Probe key points to confirm nothing was cropped

## Common failures

- Scaling resamples — type blurs first
- Do not reuse the same stroke width at small sizes

## Difference from Photoshop

Photoshop uses Export As or Image Processor; the difference: our batch is a script and needs no Photoshop process.

## Verify

```
compo render <dir> -o /tmp/manual-1x.png
```
