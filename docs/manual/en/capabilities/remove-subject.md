---
id: remove-subject
kind: capability
status: done
family: retouch
tool: compo_cut_subject
ui: 滤镜 › 移除主体（内容感知填充）
verify: compo probe <dir> --region 200,160,200,160
ps: Photoshop does it in two steps (Select Subject, then Content-Aware Fill); we ship one command, and an agent composes `compo cut-subject` + `heal`.
---
# Remove subject

## When to use it

One command to delete a person or object: cut the subject, then content-aware fill the hole it leaves.

## Three steps

1. Select the layer
2. Filter › Remove Subject
3. Check the seam and touch it up on the mask

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A busy background behind the subject will not fill cleanly
- Grow the canvas first when the subject touches the edge

## Difference from Photoshop

Photoshop does it in two steps (Select Subject, then Content-Aware Fill); we ship one command, and an agent composes `compo cut-subject` + `heal`.

## Verify

```
compo probe <dir> --region 200,160,200,160
```
