# T02 — 批量同配方 batch (one recipe, N photos, one pass)

Task card #2 of [photographer-raw-batch](../README.md). Status:
**card + tooling landed 2026-11-14 (autonomous round).**

T01 proved the recipe PER PHOTO; this card proves it ACROSS PHOTOS: the
batch driver runs N photos through ONE pipeline invocation — each photo
gets the key-adaptive recipe (the T01 skeleton: histogram read →
high/low/flat/bimodal tier + per-key bands), its own developed
deliverable, its own `develop.mjs` verdict, and a BATCH REPORT
summarizing N/N pass with per-photo key/tier evidence.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `../materials/raw/` — FOUR registered real photos
  (sky-clouds bimodal / window-portrait low-key / lake-mountains
  calm-bright / sunset-stream low-key warm)
- **Deliverable 交付物:** `developed/` — one JPEG per photo + `batch-report.json`
  (per-photo verdict + tier)

## Acceptance 验收

Each photo runs the full T01 clause set (`../T01-develop/accept/develop.mjs`,
per-key declared bands — the same standard as T01, no batch discount);
the batch report then requires **N/N pass** — one recipe skeleton, every
photo. The image gate eyeballs all four developed photos against their
originals (the owner gate).

## Runs 执行

`runs/` — dated dirs (developed/ + batch-report.json + verdicts), the
ladder in `RECORDS.md`.
