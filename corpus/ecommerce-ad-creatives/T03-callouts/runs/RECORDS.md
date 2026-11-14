# RECORDS — T03 callout chips 卖点强化 执行记录

## 2026-11-14 — materials 素材 (autonomous round, the direction's last card)

- The callout reference registered: a REAL product poster with the
  feature-label grammar (远距离拾音/无线传输/彩屏显示/长效续航 pinned to
  the product) — 2880×2880, image-search index, watermark-free. SHA256SUMS
  updated (3 references now).

## 2026-11-14 — runs 1-2: the standard hero (tooling shakedown)

- Tooling shakedown before any verdict reading: the generator's field
  gradient asset was never written (the ops referenced it — ENOENT), and
  the instrument's leader-line sampler assigned to a const loop variable.
- Verdict then: **FAIL 8/9** — the stage-white probe read CHIP RED
  (206,26,26): the right-side chips annotate OVER the stage's right edge
  BY DESIGN (the reference pins labels on the layout), so the white probe
  moved to the bottom-left patch the chips don't cover (probed clean
  white first, then moved the window).

## 2026-11-14 — run 3: standard — **PASS 9/9 (Δ0.9)**

- Self-inspection: four callout chips (主动降噪 -42dB/40小时续航/蓝牙
  5.3/Hi-Res 认证) alternating left/right, leader lines landing ON
  features (headband, earcup, controls, hinge), anchor dots present; the
  chips never cover the product's face areas; the composition reads as a
  real 卖点标注 hero.

## 2026-11-14 — run 4: variant (watch: 心率监测/7天续航/50m 防水/NFC 支付)

- Verdict: **FAIL 8/9 — fidelity Δ17.5**: the pale watch made the
  annotation overlays' share of the fidelity window DOMINANT (the dark
  headphones had masked the same flaw in the standard run). Fixed with
  the T04 covered-corner discipline: declared overlays excluded from
  BOTH fidelity windows symmetrically (chips as boxes, leader lines as
  4px corridors along the declared segments).
- Then two instrument hygiene slips caught by syntax/run (a stale source
  scan left from a partial replace; an asymmetric denominator pair —
  n1 counted all px while n2 skipped covered px, pushing m above 255 and
  the Δ to impossible 545/1562; the impossibility of the number was the
  tell). Final: **PASS 9/9 (Δ0.2)** — pixel-faithful placement confirmed.
- Self-inspection: blue theme, watch centered, the four chips (心率监测/
  7天续航/50m 防水/NFC 支付) with leaders landing on face/crown/strap.

## The ladder 评级

- Standard + variant: **PASS** (registered real cutouts annotated —
  细节保留 intact; chips/lines/dots = engine-templated annotation
  vocabulary).

## Lessons (fixed in-round, standing practice)

- Annotation overlays are DECLARED overlays: fidelity/presence windows
  exclude them symmetrically (both windows, both models) — the T04
  covered-corner rule generalized.
- An impossible number (Δ > 255 on channel means) is a DEBUG PRINT, not
  a threshold decision — the denominator asymmetry announced itself as
  mathematical impossibility.
