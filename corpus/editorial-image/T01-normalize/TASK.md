# T01 — 归一化批 + 署名条 (normalize batch + credit strips)

Task card #1 of [editorial-image](../README.md) — the wire-service
craft: TWO photos normalized to ONE declared wire register (exposure
evened, neutral WB, standard contrast) with the credit strips (「PHOTO ·
来源」) as engine text layers, and the CROSS-PHOTO consistency measured
(the unification deltas ≤ declared). NO stylization — the wire look is
the absence of a look.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-skyline-dusk.jpg` + `materials/raw/raw-film-crew.jpg`
- **Deliverable 交付物:** `photos/{skyline,crew}/deliverable.jpg` ×2 +
  per-photo spec + a parsed batch verdict

## Design 设计 (declared)

Per-photo camera-raw recipes toward the wire register: mean luma
110..135 · WB neutrality |R−B| ≤ 12 · contrast spread (p90−p10)
60..100 · clipping ≤1%. Cross-photo deltas: luma ≤ 15 · WB ≤ 8. The
credit strips: 「PHOTO · PEXELS」 size 28 [200,200,205] bottom-left
(20, H−44) per photo.

## Acceptance 验收 — `accept/normalize.mjs <photos-root>`

Per photo: dims; register (luma/WB/spread bands); clipping ≤1%; the
credit strip ink ≥3% (light px in the declared strip window). Cross:
|Δluma| ≤ 15 · |ΔWB| ≤ 8 across the two photos. BATCH parsed.

Human clauses: the two photos read as ONE wire session (the same
neutral register); no stylization visible.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
