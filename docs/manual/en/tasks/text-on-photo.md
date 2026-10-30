---
id: text-on-photo
kind: task
status: done
family: layers-blend
ui: 文字工具 (T) → 输入 → 图层 › 图层效果（投影/描边）
verify: compo probe <dir> --region 100,60,300,100
ps: Same as Photoshop’s type plus layer styles; the difference: no character/paragraph panels — styling lives in the options bar.
---
# Type over a photo

## When to use it

Posters, covers, social images: type must sit on a photo and stay readable.

## Steps

1. Click with the type tool and enter the title
2. Set font, size, colour
3. Add a 1–2 px shadow or stroke
4. Drop the text layer to 20–40% opacity if needed

## Common failures

- A thick stroke closes up small type
- A shadow distance above 4 px reads dirty

## Difference from Photoshop

Same as Photoshop’s type plus layer styles; the difference: no character/paragraph panels — styling lives in the options bar.

## Verify

```
compo probe <dir> --region 100,60,300,100
```
