# ISSUES — the problems ledger 问题台账 (2026-11-11)

**The autonomous-run protocol 只记录不修**: the scheduled corpus runs
RECORD every problem they surface here and keep moving — no repair
rounds during autonomous runs. The owner (or a later dedicated round)
works this queue. Deliverable-iteration on the CURRENT task card is the
task itself and proceeds as normal; anything systemic gets logged and
the run moves on. A task card a defect pins dead is marked
`BLOCKED (issue #N)` in its direction's PROGRESS.md and the run advances
to the next task that CAN proceed.

自主续跑协议：跑出来的问题按类记录在本台账，记录完继续推进，不展开
修复轮；交付物本身的迭代照常。被缺陷钉死的任务卡在其方向的
PROGRESS.md 标 `BLOCKED (issue #N)`，跳到下一个能推进的任务。

## Entry format 条目格式

`- #N [class] date · direction/task · one-line symptom · evidence path(s) · (status)`

Classes 分类:
- `software` — an engine/CLI/instrument defect (compo's fault)
- `skill` — a craft outcome defect (my execution's fault, not the engine's)
- `engine-finding` — a verified engine behavior/convention worth a Track B
  queue row (also add one line to docs/main-line-status.md's Track B section)
- `material` — a source-asset problem (license, quality, mismatch)

Status: `open` (default) → `fixed <date> <commit>` when a later round
closes it → `wontfix <reason>` by owner decision only.

## Entries 条目

(none yet — seeded 2026-11-11 with the protocol)
