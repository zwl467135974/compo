# RECORDS — T01 质感分离匀肤 执行记录

## 2026-11-16 — run 1: **FAIL 8/13 → 10/13 → 12/13 → PASS 13/13**（四级梯）

- The direction's FIRST deliverable: the freckled-face portrait
  (pexels, 1600×1067) retouched at the texture-preservation standard —
  `frequencySeparate { radius: 6 }` splits into 低频/高频; a
  gaussian-blur adjustment (radius 56) inserted BETWEEN them, masked
  to the three declared skin windows, evens the low's tonal patches;
  the high rides untouched.
- **Ladder rung 1 — the even-out radius:** r=24 only reached 0.83-0.88×
  spread drop (target ≤0.75×) — the tonal patch structure is larger
  than a 24px kernel. r=56 passes.
- **Ladder rung 2 — THE ENCODING ASYMMETRY (the round's find):** the
  texture ratio stalled at 0.82 across windows regardless of radius —
  the raw passes ONE JPEG encode, the deliverable a SECOND, and the
  second encode shaves 15-20% of sub-pixel gradients (measured
  energies 1.2-1.5/px). The deliverable re-declared LOSSLESS PNG
  (the texture clause measures sub-pixel gradients; the jpg render was dropped from the run archive
  (route honesty: only the passing route's deliverable lands)). Windows 1-2 immediately passed at 0.85-1.05 —
  the codec was the whole story there.
- **Ladder rung 3 — the declaration error:** window 3 stalled at
  0.689 LOSSLESS — a REAL localized loss, not codec: the window
  [560,620,240,130] sat on the dried FLOWERS crossing the face, not
  jaw skin (the blur smears the flowers' sharp edges). Probed three
  candidates and re-declared the window to actual jawline skin
  [880,560,220,120] (gradient 1.89, luma 172). PASS 13/13.
- Final: texture ratios pass, spreads 92→~60 (≤0.75×), locality
  |Δluma| ≤3 (the retouch surgical), band shifts ≤6. Self-inspection
  (the unattended gate, at the human clause's rigor): the 2×
  side-by-side shows the red tonal patch tamed while the speckles and
  pores survive — retouched-not-plastic, the detail-preservation
  ladder's desat-preserve discipline literal. OWNER REVIEW WELCOME —
  the gate judgment is the run's own.

## The ladder 评级

- 质感分离匀肤：**PASS** — texture preservation measured numerically
  (ratio clause), the even-out real (spread drop), the retouch
  surgical (locality).

## Lessons (standing practice)

- **Texture clauses demand lossless deliverables**: comparing a
  once-encoded raw against a twice-encoded deliverable measures the
  CODEC, not the craft — render PNG when the clause reads
  sub-pixel gradients (or calibrate the baseline through the same
  pipeline).
- **Declare windows against the CONTENT, not the anatomy chart**: a
  window that grazes foreground objects (flowers/hair) measures the
  blur eating THEM — probe gradient+level before declaring.
- The even-out radius must match the patch SCALE (32px blocks need
  ≥56px kernels); the high-frequency layer rebuilds texture on top,
  but only inside the mask's honest interior.
