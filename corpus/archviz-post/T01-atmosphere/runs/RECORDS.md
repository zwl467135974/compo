# RECORDS — T01 氛围光影 执行记录

## 2026-11-15 — the build: the lens-effects struct + two measured
## re-declarations

- **ISSUES #16 [software]**: the lens-effects one-settings validation
  REQUIRES all ~25 fields while format.md says "All fields
  additive-optional; absent rides the kernel defaults" — the kernel
  semantics are additive-optional but the loader's validation is
  all-required. The corpus passes the full struct with documented
  defaults (the editor's defaults from dialogs.ts).
- **the temperature-vs-sky discovery**: temperature +12 moved the BLUE
  SKY's R-B by only Δ1.4 — a blue sky's R-B sign doesn't flip under a
  mild warming. The golden-hour warmth lives on the FACADE (the sunlit
  surfaces); the sky stays cool. The warmth clause moved to the facade
  window + the sky declared a cool band (|ΔR-B| ≤ 20).
- **the register band widened to [-25, +15]** (volumetric-aware): the
  volumetric light BRIGHTENS where the shafts land — the dusk look is
  not a uniform darkening; the declared clamp guards against runaway,
  not against the light itself.

## 2026-11-15 — final: **PASS 8/8 + human gate PASS**

- The deliverable reads as golden hour: the volumetric light from the
  sky top-right (shaft +10 luma over the raw), the facade warmed (ΔR-B
  +15+), the mist softening the air (energy ≤0.92×), the facade texture
  intact (≥0.85× — the atmosphere is NOT blur), the sky staying cool.
  The architecture reads crisp. **Human gate PASS.**

## The ladder 评级

- 氛围光影: **PASS** — camera-raw dusk register + the photo-filter warm
  layer + lens-effects volumetric/mist, all measured as bands with
  mechanisms.

## Lessons (standing practice)

- The lens-effects one-settings struct: pass it FULL (all ~25 fields)
  — the loader validates all-required while the kernel defaults would
  handle absence (ISSUES #16).
- Temperature sliders don't flip a blue sky's R-B — golden-hour warmth
  is measured on the sunlit surfaces, the sky stays cool.
- The register band must account for the ADDITIVE effects (the
  volumetric light brightens) — a "dusk = darker" clamp contradicts the
  light being added.
