# RECORDS — T01 三底规格照 执行记录

## 2026-11-15 — the instrument built; three plumbing deaths, one probe

- The rewritten instrument lost TWO definitions in the rewrite: `grab`
  (the ImageData grab helper) and `const D = await grab(del)` — both
  silently absent until the first clause referencing them crashed. The
  rewrite lost them because the file was assembled by patch-replaces
  that printed success without asserting — the T05/T02 lesson AGAIN
  (assert every patch landed).
- the energy closure's `w` scoping (the rewrite referenced the outer
  win-destructured w).

## 2026-11-15 — run: **PASS 3/3 + human gate PASS**

- White/blue/red: bg corners ≈ the declared standards ±12 (white ≥250);
  the face fingerprints (forehead/chin) mean Δ≤10; the crown band
  (the first non-bg px down the center column ∈ [8%, 20%] — the head
  proportion standard); no white fringe on blue/red (0 px at the head's
  side boundaries — the old white-bg did NOT follow the hair onto the
  new bgs); the face energy (glasses zone) ≥ 0.85× of the
  page-resampled baseline.
- The strip inspection first ALARMED (the face seemed full-width) —
  the probes corrected it: the margins exist (x < 150 / > 720 read bg);
  the WHITE version's margins blend into a white viewing background —
  a display artifact, not a defect. Probes over eyeballs when the
  background matches the page.

## The ladder 评级

- 三底规格照: **PASS** — the ML matte + the spec-crop geometry + the
  three declared bg fills, measured per band.

## Lessons (standing practice)

- Patch-replace MUST assert the file's post-state (grep the landed
  content), not just print a success message — two silent no-op patches
  and one lost definition in a single round, all from unasserted
  replaces.
- The energy baseline resamples the raw to the PAGE scale — comparing
  against the full-res raw measures the downscale artifact.
- A white bg "fills the frame" alarm against a white viewing background:
  probe the margins before believing the eye.
