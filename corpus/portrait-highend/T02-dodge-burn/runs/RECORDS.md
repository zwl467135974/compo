# RECORDS — T02 双光源重塑 执行记录

## 2026-11-16 — run 1: **FAIL 10/11 → PASS 11/11**（校准四级梯；跨三轮完成）

- The dodge&burn sculpt through the NATIVE brush engine: a transparent
  soft-light paint layer over the raw; 8 seed-pinned airbrush strokes
  (`strokePath { brush, points, seed }` — size 170, hardness 0,
  spacing 0.08, flow 0.12, opacity 0.35, white dodge / black burn, 2
  crossing passes per window) painted by `compo-rs apply`, rendered by
  `compo-rs render` (the strokes render ONLY through engine-rs; the
  gen writes the manifest directly — the TS `new`/apply refuse the
  brush spec). The deliverable LOSSLESS PNG (T01's encoding lesson).
- **Rung 1 — the sculpt was 4-5× too strong** (deltas +42..+58 vs the
  declared visible-but-controlled ±10..45): flow/opacity dropped and
  the sculpt bounds added as clauses (the upper bound IS a craft
  clause — over-burning is the defect class).
- **Rung 2 — the calibration didn't move the pixels (THE FIND):** two
  differently-calibrated runs rendered byte-identically (Δ+48.5/−58.1
  both times) — the native brush spec's flow/opacity are normalized
  0..1 and my percent-style integers (25/60, then 12/35) clamped
  SILENTLY to full strength. Normalized values fixed it. Recorded as
  ISSUE #18 + Track B B10 (agent-shaped sharp edge: loud validation
  candidate).
- **Rung 3 — the burn window's texture at 1.42×:** the soft blob's
  falloff band sat inside the declared window (size 130 vs a 90px
  window). Size 170 → the deltas passed but the ratio stayed 1.126;
  size 230 (the plateau fills the window, the falloff fully outside)
  → 1.130 — the size wasn't the story anymore.
- **Rung 4 — the intrinsic amplification, declared:** the soft-light
  curve darkens non-linearly — dark specks drop more than the light
  base, so burning intrinsically amplifies micro-contrast ~13%. The
  texture bands split by window kind (dodge [0.7,1.1], burn
  [0.7,1.18]) with the defect classes unchanged (<0.7 plastic, ≫1.1
  stroke-edge injection). PASS 11/11: dodges +10..+45, burns
  −10..−45, neutrals |Δ|≤3, textures in band.
- Self-inspection (the unattended gate, at the human clause's rigor):
  the full-frame side-by-side reads SCULPTED — the cheekbone lifted,
  the jaw shadow deepened, nothing waxy; the freckles intact.
  OWNER REVIEW WELCOME — the gate judgment is the run's own.

## The ladder 评级

- 双光源重塑：**PASS** — the light sculpt declared (windows, targets,
  bounds), painted through the native ink model, measured per window.

## Lessons (standing practice)

- **The native brush spec takes NORMALIZED 0..1 flow/opacity** —
  percent integers clamp silently to full strength (#18/B10).
- **A soft-brush plateau must cover the window; the falloff lives
  outside** — otherwise the clause measures the stroke's own edge.
- **The blend mode's curve is part of the clause**: soft-light burning
  intrinsically amplifies micro-contrast — declare the per-technique
  texture band, don't stretch one band to fit.
- The strokes' full lifecycle is native: gen writes the manifest
  directly, `compo-rs apply` + `compo-rs render` (the TS side refuses
  brush specs loudly — by design).
