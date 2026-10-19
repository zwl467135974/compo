# PS at its human ceiling ↔ compo desktop ↔ compo agent

Three layers, one invariant. The analysis framework:

- **Layer 1** — everything PS *is* (features, techniques) and everything a
  human has proven it can do with it (the ceiling).
- **Layer 2** — what a human can do in the compo desktop app today.
- **Layer 3** — what an agent can do through compo ops/CLI/MCP today.
- **The invariant** — desktop and agent must expose the *same* capabilities;
  only efficiency may differ. Violations are roadmap, not philosophy.

Sources: Adobe Helpx guide structure + feature pages; professional retouching
curricula (frequency separation, D&B, luminosity masks, blend-if; CN
traditions: 双曲线 / 中性灰 / 高低频); 2026 AI surface (Firefly Generative
Fill/Expand, Remove Tool, Neural Filters); published masterwork categories
(movie-poster compositing, beauty-campaign retouching, digital matte
painting, photo restoration, focus/astro stacking, batch e-commerce).

## Layer 1 — what PS is, and the human ceiling per domain

| # | Domain | PS features & core techniques | The proven human ceiling |
|---|---|---|---|
| 1 | Selection | 12+ tools, Select-and-Mask refine, color/focus range, channels-as-selection, pen paths, AI subject/object select | hair-level extraction (channel masks + refine edge) used daily in high-end composites |
| 2 | Layers & blending | stack, groups (pass-through), 27 blend modes, clipping, smart objects, layer styles, blend-if | seamless movie-poster composites: dozens of plates matched in light/color/grain via masks + blend modes + blend-if |
| 3 | Masks & channels | raster/vector/channel masks, Calculations, Apply Image, luminosity masks | zone-based landscape grading driven entirely by luminosity-mask chains |
| 4 | Tone & color | curves, levels, exposure, vibrance, HSL, color balance, photo filter, gradient map, B&W, LUTs, Camera RAW, LAB, CMYK proofing | commercial color grading: split-tone curves per channel, LAB amplification, ACR-parametric batches |
| 5 | Retouch & repair | spot/healing brush, patch, content-aware fill/move, clone stamp, dodge & burn (双曲线, 中性灰), frequency separation (高低频), defringe, liquify, puppet/perspective warp | campaign-grade beauty: pixel-by-pixel D&B sculpting + frequency-separated skin; damaged-photo reconstruction |
| 6 | Drawing & creation | brush engine w/ dynamics, shapes, gradients, type (warp text), patterns | digital matte painting for film (Dune / GOT backdrops), concept art painted start-to-finish |
| 7 | Filters & effects | blur family (gaussian/motion/field/iris/tilt-shift), sharpen, noise, pixelate, distort, render, lens corrections, plugins | astro/focus stacking (image stacks → star trails, macro extension of DOF) |
| 8 | Automation | actions, JSX scripts, batch, droplets, variables | thousand-image e-commerce pipelines; one action file = one factory line |
| 9 | AI (2026) | Firefly Generative Fill/Expand, Remove Tool, Neural Filters (restore, skin, colorize, super-res), sky replacement | one-prompt scene extension & object removal — the current frontier |

## Layer 2 — what a human can do in compo desktop today

Audited from the editor source (tools.ts / tools2d.ts / selection.ts /
smart.ts / clone.ts / heal.ts / distort.ts / text-tool.ts / camera-raw.ts /
ml-subject.ts / live.ts / effects):

- **Pointer**: move, free transform (scale/rotate/commit), four-corner warp.
- **Selection**: rect/ellipse marquee, lasso, polygon lasso, magic wand
  (flood over the live composite), add/subtract, feather; smart object select
  (click-seeded edge-stopped grow), subject select, guided matte refine
  (hair edges).
- **Paint family**: brush, eraser, blur tool, smudge, clone stamp, healing
  brush, spot heal (Create Texture / Proximity / Content-Aware).
- **Fill/shape**: bucket fill, gradient, rect/ellipse/line/roundrect shapes.
- **Other tools**: crop, type (basic), eyedropper, palette, Camera RAW panel,
  auto upright, ML subject matte (u2net, offline).
- **Layers panel**: groups + pass-through, clipping masks, adjustment layers
  (27 types), 24 blend modes, raster masks, live masks, layer effects;
  undo/redo.
- **Files**: compo project, PSD/PSB import (vector masks import as such),
  RAW/HEIF decode, 16-bit/EXR deep documents; renders bit-identical to CLI.

## Layer 3 — what an agent can do through compo today

Ops: layer stack ops (add/update/remove/reorder), masks (`setMask`
file/source/fill/**region+snap+invert+contract**, `setMaskSource` live),
pixel ops (`cleanMatte`, `heal` 3-mode, `warp` 4-corner), `importImage` /
`replaceImage`, 27 adjustments, 24 blend modes, groups; CLI `apply` /
`batch` (single-process pipelines) / `probe` (points/regions/**subject**/
deep float) / `render`; MCP server exposing the same surface.
Production evidence: 78 GPT sprite sheets repaired end-to-end (structure →
matte → color → content surgery), 13-sheet structural pass ≈ 20 min vs 6–9 h
by hand; 33-sheet iterative saturation calibration ≈ 10 min, fully gated.
Second campaign (battle-frame composition from a part library, no image
generation): 90 frames of one school composed from 6 clean parts (head /
torso / arm / ring weapon / legs) — route validated, finish quality below
production bar after N refinement rounds (see the A-layer note below).

## The invariant audit — where desktop and agent diverge

Rendering is already unified: the editor's live compositor *is* the CLI
TreeRenderer (bit-identical by construction). The divergence is in editing
primitives:

| Capability | Desktop | Agent | Verdict |
|---|---|---|---|
| brush/eraser/blur/smudge strokes | ✔ | ✘ no stroke op | **violation** — editor already records `ActiveStroke{points,tip,params}` for GPU→CPU replay; a `stroke` op is half-designed |
| clone stamp | ✔ | ✘ | **violation** — needs a `clone` op |
| gradient paint / bucket fill | ✔ | fill via `importImage{fill}` shapes only | **partial violation** |
| type authoring | ✔ | ✘ rasterized text, no text op | **violation** |
| smart object/subject select | ✔ | ✘ (ML matte only) | **violation** — needs select→mask op |
| heal rect | spot-heal brush | ✔ `heal` op | same engine, both surfaces ✔ |
| four-corner warp | ✔ tool | ✔ op | both ✔ |
| cleanMatte | ✘ no GUI entry | ✔ op | reverse violation |
| measurement (probe) | ✘ | ✔ | by design (agent's eyes) |
| batch/replay | ✘ | ✔ | by design |

## Goal 1 — the gaps

**Software gap to PS, by domain** (desktop ∧ agent combined):

| Domain | Status | What's missing |
|---|---|---|
| Selection | 🟡 near | Select-and-Mask interactivity ≈ covered by guided matte; missing: color-range op, pen/vector authoring |
| Layers & blending | 🟡 near | Dissolve/Darker-Color/Lighter-Color modes, blend-if, layer styles |
| Masks & channels | 🟡 near | luminosity-mask ergonomics, Calculations/Apply-Image named ops; vector masks are import-only |
| Tone & color | ✅ core parity | vibrance, LUT, LAB; print-managed CMYK depth |
| Retouch & repair | ✅ core parity | one-click D&B / frequency-separation ops; liquify, puppet warp |
| Drawing & creation | 🟡 | brush dynamics, patterns, warp text; **agent surface missing entirely (violations above)** |
| Filters | 🟡 | field/iris/tilt-shift (progressive-blur approximates), wave/twirl |
| Automation | ✅ **exceeds** | — (ops/batch/MCP beat actions/JSX for agents) |
| AI / generation | ❌ | Firefly-class fill/expand — the big one, deliberately scheduled for the creation phase |

**Gaps found in production (battle-frame campaign)** — all of these were
hand-rolled in scratch scripts; none exist as ops, which means every future
job re-derives them:

- **Occlusion-aware part extraction (z-decompose)** — cutting a part that
  floats over/behind others (the ring weapon behind the sleeve, over the
  black backing) requires subtracting every layer above/below in the cut
  region. Today: manual envelope masks. Needed: a `cut part` op that takes
  the layer stack and returns a decontaminated part + the holes it leaves.
- **Silhouette-constrained texture continuation** — filling the hole a
  removed part leaves behind must respect the body's silhouette edge and
  tile *only local same-garment* texture; unconstrained patchFill grabs
  foreign texture (a cape block where background belonged) and fills past
  the edge. Needed: heal with a boundary oracle + donor-class constraint.
- **Structure-aware refinement** — pixel-art strokes along circles want
  polar-space smoothing; along lines, axial. Generic majority filters
  can't express this. Needed: heal/finish with a structural prior
  (radial/symmetric/axial), plus no-growth refinement (clean strokes,
  never thicken).
- **Part-library workflow as a first-class concept** — measured extents,
  pivots, per-part provenance and pixel-exact audits vs source; today it's
  ad-hoc JSON + scripts.
- **Color-key isolation** — lifting a subject that never sits on
  transparency (weapon on a painted black backing) needs measured color
  families + geometry envelopes, not just alpha.
- **Pixel-art finishing built into heal** — flat tone clusters
  (histogram-match → ramp-snap → majority) after any synthesis; heal output
  that doesn't finish this way reads as gray mosaic.

**Agent skill gap to top-tier humans:**

- Deterministic retouching (B-layer): **efficiency already ahead by ~2 orders
  of magnitude; skill level ≈ journeyman-to-senior** on anything
  metric-verifiable (alignment, consistency, color matching — our gated
  loops converge where a human eyeballs). Top-tier *aesthetic judgment*
  (campaign-grade D&B sculpting, brand-level color taste) is not yet
  proxyable by our metrics — we verify against measurements + sampled
  vision, not against a master's eye.
- Generative work (A-layer): **zero vs top-tier** — no generation in compo
  yet; this is the creation phase's job. The battle-frame campaign sharpened
  the split: composing **from clean measured parts** (cut → decontaminate →
  complete → refine → place) is agent-feasible but converges slowly — each
  refinement round needs vision-gated iteration, and the finish never crossed
  the production bar. True 从无到有 stroke authoring (paint a new limb, a new
  emblem at art-director quality) remains far beyond both our ops and the
  models' judgment. Conversely, **parameter adjustment under a fixed
  standard** (probe → interpolate → gate) is fast, exact and repeatable —
  an agent strength, but not the scarce skill. The scarce skills are exactly
  the ones with no fixed metric: silhouette taste, texture rhythm, finish
  quality under occlusion and overlap.

## Goal 2 — the catch-up direction (priority order)

1. **Close the invariant violations** — one capability, two surfaces:
   `stroke`, `clone`, `text`, `select→mask` ops (the editor already has the
   replay structures; this is the cheapest large win). The reverse entries
   (cleanMatte / rect-heal buttons) land on the desktop in the same pass.
2. **One-click the classic disciplines** — D&B, frequency separation,
   luminosity masks, blend-if as ops (recipes already compose; ergonomics is
   what makes them PS-class). Ops and GUI buttons ship together.
3. **Creation phase with generation** — the Firefly-class gap; decide
   bundled-offline vs. service model per the "runs for everyone" floor.
   Driver: the battle-frame corpus (12 schools × 270 attack frames).
4. **Desktop adoption gate — artist validation.** The desktop side is not
   excluded and not an afterthought; it is the LAST major gate and it must be
   passed with evidence: first an agent-driven real-task pass in the GUI
   (browser automation on real jobs, catalog every friction), then a pilot
   with real artists on real work — "did they put PS down?" is the only
   acceptance metric. Tactile-breadth work (brush dynamics, liquify, layer
   styles) is built *from the friction list artists actually report*, not
   from a feature checklist.
5. **Skill-level closing** — encode top-retoucher acceptance criteria as
   probe metrics + vision gates (the saturation-calibration pattern
   generalizes: probe → interpolate → gate → replace).

## Goal 3 — technique distillation (compo-native patterns)

- **Semantic-region transplant** — localize (vision/probe) →
  `setMask{region,snap,invert}` erase → donor layer centroid-aligned →
  `setMask{region,snap}` → probe+vision verify. Ref:
  `scratch/sheet-repair-v2.cjs`.
- **Iterative color anchoring** — exposure is linear (log₂ ratio);
  saturation is perceptual: probe 5 response levels per frame, interpolate
  the crossing, then re-correct luminance (perceptual space couples into Y).
  78/78 sheets converged under a strictly-better gate.
- **Matte discipline** — ML mattes are photo-grade; pixel art wants
  deterministic passes (`cleanMatte` luminance gate: dark desaturated
  residue dies, pale glow survives).
- **Batch safety protocol** — `.orig` rename backups, deterministic replays,
  gated replacement ("not measurably better → don't ship"), audits never
  truncated.
- **Part-library composition** (battle frames) — cut each part with its
  occlusion subtracted (envelope mask from the part's color family); rebuild
  the donor body's silhouette edge from visible anchor rows and fill holes
  by same-row fold continuation with jitter (foreign texture cannot leak
  in); complete a symmetric artifact (a talisman ring) by central symmetry
  under a per-angle radial envelope; refine in the artifact's own geometry
  (polar majority for tone, no-growth) so stroke density stays that of the
  source; compose per frame with explicit z-order (body → weapon → sleeve →
  head) and keep probe points stable across iterations.
