# Task-corpus production run — the final report (2026-11-07)

The unattended run's deliverable: 10 task cards produced, run and scored
across 3 professions, with every failure attributed and the skill notes
crystallized. Run-only discipline held — the engine was never touched.

## The scoreboard

| card | direction | VERDICT | the acceptance surface |
|---|---|---|---|
| ecom-001 (pilot) | 电商主图 | PASS 6/6 | dims, corners, subject share/centering, shadow falloff, no bg leftover |
| ecom-002 | 详情页拼图 | PASS 14/14 | 5-module stack, module order, seam continuity, text bands |
| ecom-003 | 直通车推广图 | PASS 12/12 | A/B dims, subject share/centering, badge/ribbon color probes, bg-delta, subject identity |
| ecom-004 | SKU 色卡变体 | PASS 29/29 | 6 files, per-variant cap-hue rotation, geometry identical, strip texts + distinct blocks |
| portrait-001 | 人像基础精修 | PASS 7/7 | dims, skin smoothed vs the no-adj composite (0.33×), structure kept, exposure, catchlight-safe clipping |
| archviz-001 | 效果图后期 | PASS 9/9 | entourage probes ×3, vignette, depth tint, strip, facade kept |
| print-001 | 印刷海报 | PASS 7/7 | dims, full-bleed, accent bar, the CMYK build (SPP 4 + the ink coverage discipline) |
| uiicon-001 | 图标三倍导出 | PASS 26/26 | 12 files, centered, the palette held/distinct, corners transparent |
| gameui-001 | 游戏UI | PASS 9/9 | the 9-slice corners byte-intact, the edge stretch, the HUD probes |
| brand-001 | 品牌/VI | PASS 10/10 | both mockups: dims, palette probes, text bands, the refined-edge check |

**10/10 cards PASS** (the scoreboard reflects the 2026-11-07 fix phase:
portrait-001's production FAIL was manufactured by its acceptance
instrument — see defects.md S1's resolution; the engine was verified
healthy and untouched).

## The capability findings

- The agent surface (ops → apply → render) completed every card's
  pipeline without manual intervention — the JSON-driven batch path is
  production-viable across 6 professions' task shapes.
- The CMYK print build (`render --cmyk`, RSWOP) verified end-to-end
  through the task surface for the first time (the ink-coverage
  discipline included).
- The hue-saturation adjustment layers served the batch colorways
  exactly (the rotation verified ±35° at 6 settings).
- The denoise-nlm adjustment layer verified as a working skin-smoothing
  operator (the fix phase's discrimination test: the no-NLM composite
  fails the cheek criterion at 1.05×, the real deliverable passes at
  0.33× of the no-adjustment baseline).

## The defects (see defects.md)

- **0 open software defects.** S1 — recorded during production as
  "denoise-nlm (8-bit application) is a near-no-op" — was re-attributed
  in the 2026-11-07 fix phase: the engine was verified healthy in
  isolation (the raw algorithm takes the material's cheek Laplacian
  9.5 → 1.6) and through the composite (4.0 → 1.2 doc-space); the FAIL
  was manufactured by the acceptance instrument's scrambled
  Laplacian-neighbor channels (the recorded 39.3 reproduced byte-exact)
  and a vacuous baseline. The instrument was fixed and the criterion
  now isolates the denoise layer's contribution.
- **18 card-production lessons** crystallized into the 9 dual-reader
  skill notes (skills/) — the three recurring disciplines: the probe-frame
  discipline (doc space, inside regions, raw baselines), the RGBA
  compositing awareness (the transparent pixels, the semi-transparent
  edges), and the criterion calibration (measured thresholds, validated
  against known-good artifacts).

## The Phase-2 continuation candidates (the occupation map's next rows)

marketing-001 (运营视觉, 60), game-art-textures (30), print-packaging
(包装, part of the 36 print row), UI-app-asset variants. The flywheel
from here: each new core raise lands with cards from this corpus; each
failed re-run files a defect or updates a skill.
