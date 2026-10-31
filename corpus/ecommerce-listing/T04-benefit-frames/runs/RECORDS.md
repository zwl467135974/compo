# Run records — T04 benefit-frame ladder (2026-10-31)

Five materials through `run-frame.sh` (T02 cutout → frame template →
render → `accept/frame.mjs`); deliverable + verdict per directory; the
ladder table with copy lives in [../TASK.md](../TASK.md).

## Instrument-birth findings (run #1, resolved in-run)

1. **Visible-content must be relative to the frame's OWN bg** — a dark-bg
   frame's whole canvas read as content under the white-bg instruments'
   absolute threshold. The corners' median luminance is the bg reference;
   content = px ≥40 luminance away. (First wiring bug: the comparison used
   the null-fallback 255 instead of the computed reference — caught by an
   edge-pixel scan.)
2. **Product-presence floor by evidence** — 5 materials measured
   14.0–19.1% alpha share; floor 0.15 → 0.13 (anti-speck only).

## F9 verdict — CJK type depth (the task's standing question)

**NOT a gating factor.** Microsoft YaHei bold renders 静界·主动降噪 /
40小时长续航 / Hi-Res 音质认证 / 轻量缓震跑鞋 crisply through compo's live
text layers — no tofu, no fallback boxes, correct metrics at 42–66px.
Point text + paragraph box + faux bold cover the 卖点图 shapes.

## Human clauses 人工条款

| material | verdict | reason |
|---|---|---|
| headphones-yellow-bg | **FAIL (human: clean edges)** | the T01 fringe artifact GLOWS yellow on the dark bg — invisible on white, prominent on dark. → **F10 (cleanMatte defringe) priority raised**; dark-bg frames need it |
| others | pass | clean edges, copy correct, layout as templated |

## Outcome 结果

**T04 CLOSED — 5/5 PASS (instrument) / 1 human-clause fail filed to F10.**
The frame pipeline consumes the committed T02 cutouts directly — the
direction's tasks compose: T01's matte feeds T02's transparency feeds
T04's frames.
