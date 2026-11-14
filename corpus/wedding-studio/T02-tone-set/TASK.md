# T02 — 全组影调统一 (set tone unification)

Task card #2 of [wedding-studio](../README.md) — the SET craft: the
couple's photos land in ONE declared tone register (the airy-warm
wedding grade) via per-photo key-adaptive camera-raw recipes. The
unification IS the deliverable: each photo gets its own sliders (the
groom is sunny-bright, the beach is a heavy-contrast sunset), and the
instrument measures the CROSS-PHOTO deltas — the register is defined by
where both photos land, not by any single photo's look.

The airy-warm register (declared): mean luma 135..165 · warmth R/B
1.10..1.22 · mean saturation 0.18..0.30 · contrast spread (p90−p10)
70..110. Unification deltas: luma ≤15 · warmth ≤0.06 · sat ≤0.05.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-groom.jpg` + `materials/raw/raw-beach-couple.jpg`
- **Deliverable 交付物:** `set/{groom,beach}/deliverable.jpg` + per-photo
  spec + a parsed batch verdict

## Acceptance 验收 — `accept/tone.mjs <set-root>`

Per photo:

| # | clause | value |
|---|---|---|
| 1 | dims | native |
| 2 | register | the four measured axes inside the declared bands |
| 3 | no clipping | the clipped-pixel share (any channel at ≤2 / ≥253) ≤ 1% |
| 4 | texture retention | a declared texture window's energy ≥ 0.85× the raw's |

Cross-photo (the unification):

| # | clause | value |
|---|---|---|
| 5 | register deltas | \|Δluma\| ≤ 15 · \|Δwarmth\| ≤ 0.06 · \|Δsat\| ≤ 0.05 across the two photos |

BATCH verdict parsed. Human clauses: the set reads as ONE session —
the same airy-warm session feel on a sunny portrait and a sunset beach
shot; no orange skin; no washed beach.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
