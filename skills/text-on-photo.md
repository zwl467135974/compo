---
name: text-on-photo
description: Posters, covers, social images: type must sit on a photo and stay readable.
---

# Type over a photo

**UI:** 文字工具 (T) → 输入 → 图层 › 图层效果（投影/描边）
**Photoshop:** Same as Photoshop’s type plus layer styles; the difference: no character/paragraph panels — styling lives in the options bar.

## When
Posters, covers, social images: type must sit on a photo and stay readable.

## Steps
1. Click with the type tool and enter the title
2. Set font, size, colour
3. Add a 1–2 px shadow or stroke
4. Drop the text layer to 20–40% opacity if needed

## Traps
- A thick stroke closes up small type
- A shadow distance above 4 px reads dirty

## Verify
```
compo probe <dir> --region 100,60,300,100
```
