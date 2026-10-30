---
id: gif-delivery
kind: task
status: done
family: files
ui: 文件 › 导出… → GIF（动画）；只有带动画帧的工程才出现
verify: compo validate <dir>
ps: Same as Photoshop’s Save for Web; the difference: no manual dithering or colour-table control.
---
# GIF animation delivery

## When to use it

Chat stickers, loading spinners, simple motion: one project with several frames exported as a looping GIF.

## Steps

1. Import a GIF or add animation frames to a layer
2. Check each frame’s duration
3. File › Export… and pick GIF
4. Confirm the loop and colours in a browser

## Common failures

- GIF has 256 colours, so gradients band
- Too many frames makes a huge file — drop frames

## Difference from Photoshop

Same as Photoshop’s Save for Web; the difference: no manual dithering or colour-table control.

## Verify

```
compo validate <dir>
```
