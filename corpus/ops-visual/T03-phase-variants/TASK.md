# T03 — 文案阶段变体 (copy-phase variants)

The direction's LAST card — the campaign's copy PHASES over one frame:
**预热 (warm-up)** → **爆发 (peak)** → **返场 (encore)**. The KV frame
(hero, scrim, title, brand) is constant; the PHASE SYSTEM is the
variable: the badge text/color, the subtitle, and the accent register
per phase (warm amber → open green → encore maroon — the campaign's
temporal color code).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-kv-coffee.jpg` + the T01 frame
- **Deliverable 交付物:** `variants/{warmup,peak,encore}/deliverable.jpg`
  + per-phase spec + a parsed batch verdict

## Acceptance 验收 — `accept/phases.mjs <variants-root>`

Per phase: dims; hero fingerprint mean Δ≤10; title ink ≥6%; subtitle
ink ≥4% (per-phase declared text/window); badge: the phase color share
≥40% + the white label ink ≥4% (per-phase declared text); brand ink
≥3%; safe zone geometry. BATCH verdict parsed.

Human clauses: the three phases read as a CAMPAIGN TIMELINE (the same
look, three moments); each phase's badge/color reads its register
(warm amber预告, open green开业, encore maroon返场).

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
