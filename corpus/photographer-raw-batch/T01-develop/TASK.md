# T01 — ACR 式显影配方 (the development recipe)

Task card #1 of [photographer-raw-batch](../README.md). Status:
**card + materials + tooling landed 2026-11-14 (autonomous round).**

A photographer's development recipe, DECLARED and applied reproducibly:
`camera-raw { exposure: +0.55, contrast: +18, highlights: −20, shadows:
+25, temperature: +12, vibrance: +14 }` — the classic lift-the-flat-raw
move (raise mids, protect highlights, open shadows, warm slightly, pop
the muted colors). The engine rides **Photoshop's measured Camera Raw
tables** (the industry oracle bundled in the engine). Two real photos
(sky landscape, window portrait) receive the SAME recipe — the
generality claim: one recipe, every photo, measurably the same
DIRECTIONS of change with photo-specific magnitudes.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `../materials/raw/` — raw-sky-clouds.webp (720×1280),
  raw-portrait-window.jpg (1280×1280), real photographs from the web
  index (registered with source URLs)
- **Deliverable 交付物:** `<stem>-developed.jpg` per photo (full
  resolution), plus the undeveloped copies as the measurement baseline

## Acceptance 验收 — `accept/develop.mjs <developed> <original> <spec>` (declared-spec verification)

| # | clause | value |
|---|---|---|
| 1 | dims preserved | the developed size == the original's |
| 2 | luminance lift | the mid-band (lum 96..160) mean rises by 8..48 — the lift, declared direction and bounded |
| 3 | highlights protected | the top band (lum ≥ 220) mean moves DOWN (the −20 highlights pull recovery) or stays within ±6 — never up |
| 4 | warmth shift | the mean R/B ratio rises ≥ 4% (the +12 temperature warms) |
| 5 | contrast spread | the luminance p95−p5 spread grows ≥ declared spreadMin (10 default; 7 for the bimodal-protect branch — its bright end is PINNED by the highlight protection, the growth comes from the shadow opening) |
| 6 | vibrance pop | the mean chroma (max−min) rises ≥ 6, with LOW-chroma px (≤ 30) rising by less than HIGH-chroma px (the vibrance asymmetry) |
| 7 | no destructive clipping | developed px at 0 or 255 ≤ 1% each end |
| 8 | texture survives | high-pass energy ratio (developed/original on the Laplacian magnitude) ≥ 0.9 — the desat-preserve ladder clause |
| 9 | recipe generality | BOTH photos pass clauses 2–8 under the SAME declared recipe |

Human clauses (the [quality bar](../README.md)): the developed photo
looks BETTER (the flat raw opened up, not crushed); the warmth reads
golden-hour, not orange-CAST; texture visibly intact at 100% (the owner
gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
