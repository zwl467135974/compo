---
name: remove-subject
description: One command to delete a person or object: cut the subject, then content-aware fill the hole it leaves.
---

# Remove subject

**Tool:** `compo_cut_subject`
**UI:** 滤镜 › 移除主体（内容感知填充）
**Photoshop:** Photoshop does it in two steps (Select Subject, then Content-Aware Fill); we ship one command, and an agent composes `compo cut-subject` + `heal`.

## When
One command to delete a person or object: cut the subject, then content-aware fill the hole it leaves.

## Steps
1. Select the layer
2. Filter › Remove Subject
3. Check the seam and touch it up on the mask

## Traps
- A busy background behind the subject will not fill cleanly
- Grow the canvas first when the subject touches the edge

## Verify
```
compo probe <dir> --region 200,160,200,160
```
