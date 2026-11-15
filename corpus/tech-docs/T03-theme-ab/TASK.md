# T03 — 版式 A/B (theme A/B)

The direction's LAST card — the SAME step-plate structure (three panels
+ badges + names + captions + header) rendered in TWO declared themes:
**light** (bg [245,244,242], dark type — the T01 register) and **dark**
(bg [26,28,32], light type — the inverted register). The craft: a theme
is a REGISTER SWAP (the geometry identical, the colors inverted), and
the instrument's clauses are polarity-aware per theme.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the three stage materials (the T01 panels' sources)
- **Deliverable 交付物:** `themes/{light,dark}/deliverable.jpg` ×2 +
  per-theme spec + a parsed batch verdict

## Acceptance 验收 — `accept/themes.mjs <themes-root>`

Per theme: dims; bg ≈ the declared theme color ±8; header + name +
caption ink with PER-THEME polarity (light theme: dark ink; dark theme:
light ink); badges identical (green ≥40% + white numeral ≥4% — the
identity device survives the swap); panel fingerprints mean Δ≤10; safe
zone. BATCH verdict parsed.

Human clauses: the two themes read as the SAME documentation (the
structure identical, the register inverted); the dark theme's type
legible (no dark-on-dark).

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
