# The Photoshop technique universe vs. compo today

A gap analysis, written after a production arc that repaired 78 GPT-generated
sprite sheets end-to-end with compo ops alone (structure → matte → color →
content surgery). Sources: Adobe Helpx user-guide structure, professional
retouching curricula (frequency separation, dodge & burn, luminosity masks,
blend-if — EN and CN traditions alike: 双曲线 / 中性灰 / 高低频), and the 2026
AI feature set (Generative Fill, Remove Tool, Neural Filters).

The point of this document: know the whole map, know exactly where we stand,
and know what "parity" means for an agent-native editor.

## 1. The taxonomy — what "knowing PS" decomposes into

Nine domains. Every PS course, book and masterclass is a walk through these:

1. **Selection** — marquee / lasso / magic wand / quick selection / object &
   subject select / Select-and-Mask refine / color range / focus range /
   channels-as-selection / pen paths.
2. **Layers & blending** — the layer stack, groups (pass-through), 27 blend
   modes, clipping masks, smart objects, layer styles, blend-if.
3. **Masks & channels** — raster masks, vector masks, channel masks,
   Calculations / Apply Image, luminosity masks.
4. **Tone & color** — curves, levels, exposure, vibrance, hue/saturation,
   color balance, photo filter, gradient map, B&W convert, LUTs, Camera RAW,
   LAB techniques, CMYK soft proofing.
5. **Retouch & repair** — spot healing, healing brush, patch, content-aware
   fill/move, clone stamp, dodge & burn (双曲线 dual-curve, 中性灰 neutral-gray
   are D&B disciplines), frequency separation (高低频), defringe /
   decontaminate, liquify, puppet warp, perspective warp, free-transform
   distort.
6. **Drawing & creation** — brush engine with dynamics, shapes & vector,
   gradients, type, patterns, painter workflows.
7. **Filters & effects** — blur family (gaussian / motion / field / iris /
   tilt-shift), sharpening, noise, pixelate, distort (wave / twirl / ripple),
   render (clouds), lens & camera corrections, filter gallery, plugins.
8. **Automation** — actions, scripts (JSX), batch, droplets, variables.
9. **AI (2026)** — Generative Fill / Expand (Firefly), Remove Tool,
   Neural Filters (skin smoothing, colorize, super-resolution, style
   transfer), sky replacement, subject selection.

## 2. Domain-by-domain: PS ↔ compo

Legend: **op** = agent-drivable via ops/MCP · **gui** = editor feature ·
**recipe** = composable from existing pieces · **gap** = absent.

| Domain | Photoshop | compo today | Verdict |
|---|---|---|---|
| Selection | interactive tools + Select-and-Mask | gui: marquee/lasso/magic-wand, add/sub, feather. op: probe-driven regions, `setMask{region,snap,invert,contract}` bridges semantic boxes, live masks (`maskSourceId`), ML subject matte | parity for agent flows; interactive Select-and-Mask refinement = gui gap (guided matte in `smart.ts` covers hair edges) |
| Layers & blending | 27 modes, pass-through, clipping, smart objects, styles, blend-if | op+gui: 24 blend modes, pass-through groups, clipping masks (v2), adjustment layers, groups masks (v3); ops are atomic & auditable — the whole manifest *is* the smart object | near-parity; missing Dissolve / Darker-Color / Lighter-Color / blend-if / layer styles; our doctrine: non-destructive by construction, bake only on explicit ops (`cleanMatte`/`heal`/`warp`) |
| Masks & channels | raster/vector/channel masks, Calculations, luminosity masks | op+gui: raster masks (file/source/fill/region+snap), vector masks, live masks (v4). Channel math: **recipe** via adjustment + live mask, no named op | strong; luminosity-mask recipes unergonomic — candidate ops |
| Tone & color | full panel incl. vibrance, LUT, LAB, ACR, CMYK pipeline | op: 27 adjustment types (curves, levels, exposure, hue-saturation, color-balance, gradient-map, B&W, camera-raw, lens-correction…), deep color (16-bit PNG / EXR float compositor), CMYK core (`cmyk.ts`) | core parity incl. deep color PS charges a premium for; vibrance/LUT/LAB = gap |
| Retouch & repair | the full tool family | op: `heal` (3 modes, PatchMatch engine), `cleanMatte` (defringe + shadow-kill; beat ML matte on pixel art), `warp` (four-corner, convex=perspective / folded=triangles). gui: clone stamp, healing brush, spot heal. recipe: D&B and frequency separation compose from curves + gaussian + masks | deterministic parity; D&B / 高低频 deserve one-click ops; liquify / puppet warp = gap |
| Drawing & creation | brush engine, shapes, gradients, type, patterns | gui: brush/eraser/fill/gradient/stroke + text tool; op: rect/ellipse/line/roundrect fills, gradient-map | creation side is the declared next phase; no pattern fill, no brush dynamics |
| Filters & effects | deep catalog + plugins | op: gaussian/motion/progressive blur, bloom, vignette ×2, grain/noise/dither, scanlines, CRT, tonal-contrast, sharpen, denoise, defringe, chromatic-aberration | good coverage for game-asset/photo-retouch work; wave/twirl/field/iris = gap |
| Automation | actions / JSX / batch | **op streams**: `compo apply/batch`, MCP server, probe measurement loop, `.orig` rename protocol, deterministic replays | **we win here**: PS automation is a bolt-on scripting layer; ours is the primary interface — auditable, diffable, replayable |
| AI | Firefly generative fill/expand, Remove Tool, Neural Filters | ML subject matte (u2net, bundled, offline, dual-target). No generation yet | deliberate: "runs for everyone" floor is CPU-offline; generation = creation-side roadmap |

## 3. compo-native patterns (validated in production)

Recipes that have no one-command PS equivalent because they are *measurement
closed loops*, not tools:

- **Semantic-region transplant** (head/prop consistency across frames):
  vision or probe localizes → `setMask{region,snap,invert:true}` erases the
  bad region on the base layer → donor frame imported as a layer, aligned by
  region centroids, `setMask{region,snap:true}` → render → verify with
  `probe --subject` + vision. Reference implementation:
  `scratch/sheet-repair-v2.cjs`.
- **Iterative color anchoring**: exposure is linear (log₂ of luminance ratio);
  saturation units are perceptual — probe the real response per frame (render
  5 levels, interpolate the crossing of the reference value), and re-correct
  luminance after saturation because the perceptual space couples into Y.
  Validated: 78/78 sheets converged with a "strictly better or don't replace"
  gate.
- **Matte discipline**: ML mattes are photo-grade; pixel art needs
  deterministic passes (`cleanMatte` with the luminance gate — dark
  desaturated residue dies, pale glow falloff survives).

## 4. The derivation

**Where compo already matches or exceeds PS (2026) for its target user —
an agent:**

- The deterministic retouch core (layers/masks/adjustments/blending/heal/
  warp/clone) is at functional parity, and every step is *measurable*
  (`probe` gives exact numbers; PS has no equivalent of reading back truth)
  and *replayable* (deterministic ops + backups; PS history is ephemeral).
- At scale we are two orders of magnitude faster on batch consistency work:
  13 sheets ≈ 20 min agent vs 6–9 h by hand; 33-sheet saturation calibration
  ≈ 10 min, fully gated.
- Deep color and CMYK cores exist without image-library dependencies.

**Where PS is ahead and stays ahead for now:**

- **Generative AI** (Firefly fill/expand, Remove Tool, Neural Filters) — the
  biggest gap, and the one our priorities consciously deferred to the
  creation phase.
- Tactile breadth for humans: brush dynamics, liquify/puppet warp, layer
  styles, blend-if, Select-and-Mask interactivity, LUT/LAB/vibrance.
- The ecosystem: plugins, fonts, print-managed CMYK pipeline depth.

**The honest one-line conclusion:** for B-layer (deterministic) retouching,
compo is a credible PS replacement *for agents* — not because it has every
tool, but because its measurement loop + op discipline beat eyeballing; for
A-layer (generative) work and human-first tactile editing, PS keeps the crown
today, and our roadmap (creation phase) decides how much of it we take.
