---
name: object-remove
description: Passers-by, wires, bins: leave only the subject.
---

# Remove clutter

**UI:** 选区 → 编辑 › 内容感知填充；或 滤镜 › 移除主体
**Photoshop:** Same as Photoshop’s Content-Aware Fill; the difference: no sampling-area brush.

## When
Passers-by, wires, bins: leave only the subject.

## Steps
1. Select the clutter, slightly larger than it
2. Content-Aware Fill
3. If the seam shows, contract and retry
4. Finish structural lines with the clone stamp

## Traps
- Railings and brick joints break
- A large busy background will not fill in one pass

## Verify
```
compo probe <dir> --region 280,200,160,120
```
