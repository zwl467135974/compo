# Task-corpus Phase 1 — unattended production run ledger

[运行台账——无人值守生产轮的状态锚点。每次定时触发的会话从这里接续。]

## The standing rules (from docs/task-corpus-2026-10-31.md)

- **RUN-ONLY, NO FIXES.** A failed run is recorded and attributed:
  **software defect** (fix later) or **skill defect** (train later). Never
  modify engine/product code during this production run.
- A task card lands **with materials and an acceptance instrument**, or it
  does not land. Acceptance = probe-based objective criteria
  (pattern: scripts/task-pilot-accept.ts).
- Materials are **synthetic** (self-made — PIL/engine-generated), realistic
  per the card's brief.
- Everything lands under `cases/task-corpus/<card-id>/` (TASK.md bilingual,
  materials/, deliverable/ if any) + the acceptance script in `scripts/`.
- Do NOT push, do NOT touch docs/, engine code, or the parity gates.

## The lock protocol

- Before working: if `cases/task-corpus/.lock` exists and its mtime is
  younger than 40 minutes → EXIT immediately (the previous firing is still
  running). Otherwise create/refresh the lock.
- On exit (normal or stop-time): remove the lock.

## The stop condition

- When the local time reaches **19:30 or later**: finish the current step,
  write the final state below, **remove the lock**, call CronPauseSelf,
  and print the day's summary. (The owner returns in the evening.)

## The card queue (from the occupation map's top directions)

| # | card-id | direction | brief |
|---|---|---|---|
| 1 | ecom-002 | e-commerce 详情页拼图 | detail-page assembly: a 790px-wide long page from 4-6 product modules (hero, detail crops, spec table strip, CTA band), synth product assets; acceptance: dimensions, module order (probe color bands), seams continuity, text-band presence |
| 2 | ecom-003 | 直通车推广图 | paid-ad creative: 800×800, subject cutout + price badge + promo ribbon + 2 A/B variants (background swap); acceptance: dimensions, subject bbox share, badge present (color probe), variant delta |
| 3 | ecom-004 | SKU 色卡变体 | batch color variants: one product render → 6 SKU colorways via hue ops, name strips; acceptance: 6 files, hue deltas per variant, base geometry identical |
| 4 | portrait-001 | 人像基础精修 | portrait basics: synthetic portrait (engine-generated face-proxy), skin-smooth op + dodge/burn + crop to ID-photo ratio; acceptance: skin-texture metric proxy (high-freq energy in cheek regions), crop ratio, no structure loss (edge map delta) |
| 5 | appstore-001 | App 截图套图 | app-store screenshots: 3 device frames + caption strips from synthetic UI captures; acceptance: frame dimensions, caption text bands, 3 files |

## Progress

| # | card-id | status | attribution | notes |
|---|---|---|---|---|
| 0 | ecom-001 | DONE (pilot, PASS 6/6) | — | the reference loop, cases/task-pilot/ecom-001 |

**NEXT: card #1 (ecom-002).**

## Day summary (filled at stop time)

(pending)
