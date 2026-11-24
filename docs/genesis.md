# The Genesis track (无中生有) — agent-driven creation from nothing, zero generative models

[English](genesis.md) | [中文](genesis.zh-CN.md)

**Status: research landed (2026-11-12); all four gaps have since landed
(same day, see below) — the two pilots are the next step.** This document
is the track charter + research base: the thesis, the evidence, the
settled decisions, the gap list, the pilots.

> **The code route explodes: Claude Fable 5.2 (knowledge collected 2026-11-13)**: Anthropic's new flagship (positioned above Opus) pushed 'code-drawn imagery' to a new level — three industry-shaking tests: (1) Anthropic engineer Felix Rieseberg gave ONE prompt and let it run autonomously ~8 hours, zero human feedback, producing the playable browser FPS 'Saltline' from scratch (445M input + 2.7M output tokens, ~550 dollars at cached pricing; graphics fully PROCEDURAL, no imported assets; the artifact is a ~1.4MB single HTML bundling Three.js); (2) Matthew Berman recreated a Gears of War level in UE5 from three lines (~8.5B tokens, est. 15k dollars); (3) PURE-CODE ANIMATION: no video model, no keyframes/assets/timeline — it writes JavaScript/Canvas/SVG/Three.js (even 4800 lines of Python driving Blender's API) and draws every frame procedurally; the ink/gouache look is 'ink washes drying, white paper glowing through' expressed as semi-transparent layered render functions + noise texture + paper show-through — the same 10-second scene drawn in three hand-painted styles entirely in code (Higgsfield), a Riso-print animation at ~3500 lines of Canvas 2D. **Mechanics**: long-horizon agent loops (one agent owning the whole project beat multi-agent swarms), cached-context pricing making 445M tokens of constant self-re-reading economically viable, internalized graphics-programming literacy (Three.js/WebGL/Canvas/Blender), and the translation of style semantics into programmable math/noise/layered-render functions; still needs human steering (tends to overcomplicate). **For this line (owner correction, 2026-11-13)**: the owner reproduced the Blender route with GLM — hours of running produced nothing near a usable model, nowhere near 3A. The demo-vs-reproduction gap attributes to the model generation gap, a MISSING VISION LOOP (each iteration must render → look → adjust; writing 3D blind from error text alone always fails — the most likely single-point gap), and demo structure itself (single-camera renders + lighting hiding flaws + survivor bias; Rieseberg also spent 2 human hours post-run) — looking good in one 30s video is an order of magnitude easier than a usable model. **Verified scope narrows to: pure-code 2D graphics (Canvas/SVG animation, layered render functions) and scene-dressing 3D renders; usable 3D assets remain unverified. Aesthetic-layer refinement (owner, second test)**: with a vision model and the render→look→adjust loop added, results improved markedly — the loop works; but still far from usable, and the root cause is now precisely located: **building the geometry is just the base; rendering/texturing/materials are the bulk, and that is exactly where the model's aesthetic knowledge hits a hierarchy-level crushing gap**. Geometry is rules (verifiable — the loop checks structure); rendering/texturing is tacit taste — wear lives in crevices rather than spread uniformly, roughness variation must tell a use-story, light temperature must narrate — knowledge that lives in artists' hands, sparsely encoded in corpora; the critic vision model lacks the same layer, so the loop converges to grammatically-correct-artistically-flat. **The thesis sharpens into one dividing line: aesthetics encodable as rules → the code route works (flat 2D / ink / riso / layout grids); aesthetics as tacit taste → weights only (generation baked the taste of billions of professional images into its parameters — which is why the owner's one-shot GPT image landed). The hybrid: generation produces the tacit-taste base, code overlays the rule-encodable precision.** **NORTH-STAR REDEFINED (2026-11-13, the owner's correction — the most important entry in this ledger)**: the owner points out I underestimated Photoshop and the human masters — the real 'creation from nothing' to find and learn is DIGITAL PAINTING: masters of the Ruan Jia / WLOP / Artgerm / Craig Mullins level painting photoreal humans on a blank canvas. The craft, decomposed (this line's true spec): Loomis construction (sphere + planes + proportions) → values first in grayscale (3-5 blocks, single light, notan) → plane-based form rendering (light wrap, cast shapes, soft/hard edge control) → skin color with subsurface intuition (red-translucent ears, cool shadows, wet-zone speculars) → pore-texture brushes and a unifying grade. **The key insight: the masters' creation-from-nothing = internalized world knowledge + a rule-based pipeline + small reference anchors ('every artist uses reference') — and this pipeline is ALGORITHMIC, explicit, teachable**. It is isomorphic to diffusion (both compress anatomy/light/material world knowledge), differing only in explicit vs baked-into-weights — and explicit means ENCODABLE. The precedent exists: 3D Morphable Models and Unreal Metahuman reach photoreal human faces with pure graphics (parameters + subsurface shaders, zero diffusion). **Stage (1) LANDED (2026-11-13)**: the faceTemplate op (src/paint/facetemplate.ts + ops.ts) — cranium ellipse + brow equator + center line + side planes + jaw wedge + facial thirds + five-eye almonds + Asaro plane blocks split by lightDeg (light/mid/shadow/deep gray levels), three modes lines/planes/both, deterministic and probe-verifiable; rasterized through the pathfill coverage kernel, strokes = per-segment independent quads (a chained single even-odd polygon paints the whole path interior as a disc — learned live); Rust mirror pending (TS side first — the native CLI lacks this op until mirrored).**Stage (2) LANDED (2026-11-13)**: mode 'render' (renderHead) — the head as an analytic height field (soft-rim ellipsoid cranium + face-mass domes RSS-blended, nose wedge / socket dips / brow ridges / cheek mounds / chin mound as polynomial bumps), normals by central differences, Lambert + ambient + down-facing-surface occlusion; all polynomials + IEEE sqrt (the Rust mirror reuses the same formulas).**Stage ①+② REBUILT FROM MEASUREMENT (2026-11-13, the owner's correction — 'the face-shape construction itself is wrong; look hard at the photo')**: the ball-and-wedge was the SCHEMATIC drawn as the face — the cranium circle as the upper face plus straight jaw lines read as an egg. Rebuilt on a grid-calibrated read of the model photo (labeled-grid overlay at 4x, landmarks read by eye): the probe-script color filters had been misreading LIT HAIR as skin (maxW inflated to 123px) and THE NECK as the chin (faceH 163px vs true 111px) — every fraction from script measurement was wrong, and only the labeled grid is ground truth on a hair-covered face. The true model: brow 24% / eye 37% / nose base 64% / mouth 78% of faceH; visible max width at t=0.50 (cheekbones mid-face); outline = one continuous curve 0.63→1.00→0.21 (rounded chin, never a spike); hair mass ≈ 0.68·faceH wide flanking past the jaw; crown crest at 51% up the crown. Implementation: OUTLINE anchor table + Catmull-Rom, ONE buildGeom shared by the ① construction lines and the ② render silhouette (construction cannot drift from render — same function), features under yaw foreshortening (sideX far −45%·|turn|). Craft lessons: socket dips shade their WALLS, not their bottom (the Ny occlusion lives on the slopes); a valley between two shading domes can swallow the key light and invert the light direction (faceD widened to carry the temples); a pure side light grazes the nose crest (Lz=0 on a +z surface) so the lit flank, not the ridge, carries the highlight; feature-size ratios read off the grid (iris ≈ 0.05·faceH, lips ≈ 0.099·faceH tall, five-eye exact). Rust mirror still pending; stages ②.7 (hair strands / neck / shoulders), ③ (skin ramp), ④ (parametric people) remain.**SECOND CORRECTION (2026-11-13, owner: 'your reading of the face AND hair is wrong; focus on face/features/skin only')**: the 6x crops exposed two structural misreadings — (1) the hair is TUCKED BEHIND THE EARS: no curtains cover the face; the full outline temple→jaw is visible, both ears show (earrings included), and the hair appears only as the crown dome + a thin rim beyond the face edge + waves widening beside the jaw; (2) the face is nearly AS WIDE AS TALL: maxW = 0.885·faceH (the old 0.685 lost the shadowed cheek edges to the skin filter). Final measured canon: faceH = 0.80·h (crown 0.20h), brow 0.296 / eye 0.425 / nose 0.743 / mouth 0.823 of faceH; eye centers ±0.24·maxW (large, low-set, outer corners up, upper lid covering the iris top, double-lid crease); alar 0.33·maxW; lip corners 0.37·maxW. Rendering craft landed with it: porcelain skin ramp (high-value low-sat warm, gentle cool shift — a strong one reads mauve), cheek blush zones, nasolabial crease hints, bright-coral lips with soft lens edges, warm-chestnut hair (not black), brown irises with bright sclera and a thin lash stroke (hard discs read as panda rings). Yaw semantics corrected in the test: the FAR eye compresses toward the center under foreshortening; the NEAR eye rides with the shifted feature block. Still open in the craft layer: eye-almond length (the model's eyes are longer/tilted), hair-wave undulation, skin micro-texture — stages ②.7/③ carry them.**Third data pass (2026-11-13, owner: 'the face is carved too small; the chin shape is wrong')**: the strict skin classifier (r≥150) was amputating the soft-shadow cheek edges — a softened one (r≥138, calibrated against the probed neck/jaw tones) gives maxW = 96px = 0.82·faceH (not 0.77), so maxHalf = 0.41·faceH and every feature ratio re-normalized (eyeDX 0.247, eyeHW 0.104, alar 0.169, mouth 0.221 of maxW). The chin anchors came fuller too — (0.89, 0.50), (0.95, 0.31), (1.00, 0.10) — the earlier versions had been reading only the shadow-broken chin FRONT (22-27px runs) as the whole chin, when the shaded jaw sides carry it to ~50px. Verification discipline: the overlay tool (scripts/genesis-face-overlay.ts — construction rendered into the photo's head box, blended at 55%) is now the judge; hand-readings lost to it three times in a row. **The owner then drew the jaw answer directly on the overlay (a red line)**: jaw corner at (77,137) — i.e. t≈0.69, width 0.855·maxHalf, at the FULL face width — then a smooth C-curve to the chin (115,174). Digitized into the lower anchors ((0.69, 0.855), (0.78, 0.74), (0.885, 0.583), (0.958, 0.333), (1.00, 0.03)); the old set's 0.37 width-drop over 0.11·faceH had printed a faceted corner instead of the jaw's C-curve. Lesson: when the overlay judge and the owner disagree, the owner's drawn line is the spec. **C5 IMPASTO TASTE GATE: FAIL (owner, 2026-11-16 — '都假，从头开始的脸型线条描写就不够')**. The owner's diagnosis is the method: 点线面 (points → lines → planes) — the face construction was built as polyline strokes (Catmull-Rom through sparse anchors), which reads faceted/fake; lines must be drawn with PEN-TOOL-quality Bezier curves (anchors + handles) before the planes/values can read painterly. The fix list: (1) a cubic-Bezier evaluator for every construction curve (outline/jaw/brow/eye/lips/nose) — C1-smooth through the measured landmarks; (2) the rendered silhouette spline densified in the jaw C-curve; (3) soft-edge rendering for feature boundaries. This verdict gates T23 C5. **CLEAN REBUILD (2026-11-16, owner: 'at least give me a NORMAL face — clear features, mostly-uniform skin, correct shadows; even anime quality counts')**: three fatal defects found and fixed. (1) THE MEASURE PLUMBING WAS DEAD: rowRatios/maxHalfRatio/outlineAnchors were validated and carried in the op spec but NEVER forwarded to buildGeom by drawFaceTemplate or renderHead — every construction/render silently used the canon defaults (the eyes rendered at 0.439 while the reading said 0.398). Lesson: a param that isn't wired through is a lie validation cannot catch — probe the RENDER's rows, not the spec object. (2) The skin ramp's Math.max(100,…) floor clamped green ABOVE red in shadow — the whole shadow side rendered teal. (3) The accumulated texture layers (AOV colour patches, Asaro additive blocks, nasolabial creases, tear trough, pore grain, the 5px glaze) piled into the muddy mess. renderHead was REWRITTEN as a clean portrait pipeline: one warm skin ramp over the probed anchors (the photo's own skin varies only ~6/255 lit→shadow — a near-uniform base IS the measured truth), the height-field Lambert kept under flat-ID-photo light params (elev 25, ambient 0.62, occlusion 0.14, form turn 0.08; the cranium dome clamped at the hairline — its lower half was darkening the visible forehead), soft occlusion masks (under-nose/−lip/−chin) modulating I so the ramp keeps every hue warm, crisp eyes (sclera 243/240/236, dark-brown iris + limbal ring + catchlight, lash band thickening to the outer corner, double-lid crease), cupid's-bow lips in the probed colours with a seam, clean hair on a MEASURED silhouette — the HAIRW table from a dark-pixel scan (crown apex 0.28·faceH above the hairline, curtains plateau 0.58·faceH; the old formula capped at 0.47·faceH — the helmet-head bug) — and the ears removed (the photo's hair covers them). Feature sizes re-measured by dark-run scan: eyeHW 0.084·faceH, nostrils ±0.056·faceH apart (the old 0.016·h put them 3× too close), lips 0.156·faceH. Numeric gates: scripts/genesis-face-verify.ts — 14 probes green (skin spread 15.6 luma across forehead/cheeks/jaw vs the photo's ≈11; under-nose −27; iris-vs-sclera −200; lash dark; hair warm/dark with a lit crown). The compare sheet is honest now: all three panels in the SAME head box (photo rows 20..183), the render aligned by faceH 0.761 (hairline 59 / chin 183 exact); the faceread outlineAnchors are no longer passed (its width profile halves at the eye/mouth dark-run rows — corrupted). Draw→detect loop: score 0.905 (photo 0.933), landmarks within 3.2px. Lessons: shadows must modulate I, never shift chroma (hue patches = mud); the reference photo's lighting is FLAT — heavy form shading was wrong for this brief; measure first (dark-run scans give exact geometry — three earlier 'proportions' were wrong). **FACE-PAINT FEATURE COMPLETE (2026-11-17)**: the stroke planner shipped as a full first-class feature — format-first (three ops), MCP (compo_face_paint composite), and the editor's 面部绘画 panel (fit → base → strokes, palette swatches live). faceFit/faceRender/planStrokes on the op surface (format v14: layer.faceFit persists the fitted palette + 6px light grid + geometry + the 6px planning field — parameters only, zero photo pixels); the fit/planning modules are pure TS shared verbatim by the CLI, the MCP server and the editor (browser-safe — the matte PNG decode lives on the Node side). The planner bugs fixed on the way: the record colour scale (8-bit channels clamp >1 to white in the engine — normalized everywhere), and the strand side-lock (per-point sign flips made clamped strands jump across the face — the full-width bands). Gates: planner determinism 4/4, the op closed loop 3/3 (real photo fixture: faceFit stores v14 params → faceRender paints the fitted face → planStrokes appends 60+ replayable strokes, same seed = same plan), suite green. The remaining craft iteration is parameter work (strand density/shape, lash form, the bristle multi-blade tip from photocraft procedural.rs).

**THE FINAL TRY + THE PHOTOCRAFT BENCHMARK (2026-11-16, the owner's direction: exhaust the tools, then compare against photocraft's official capabilities)**

Final-try measurement upgrade: the eye-band dark-pixel clustering settled the pupil positions definitively (two clusters x84-100 / x135-151, centers 92/143 — spacing 51px = ±0.265·maxW; the zai vision model misread the same crop as spacing 30 — VISION MODELS ARE NOT LANDMARK INSTRUMENTS at this resolution; the calibrated classifier wins). eyeDX re-measured 0.206·faceH. The rendered lines verified against the photo boundary by row-probes: within 1-2px at every measured row (eye/brow/jaw-corner). THE GEOMETRY IS CORRECT BY THE NUMBERS.

**What photocraft has (official, from the source)**: a YuNet CNN face detector (libfacedetection port, BSD-3, plain Rust, ~100KB weights, fully offline) that returns face boxes + FIVE LANDMARKS (two eyes, nose tip, two mouth corners) with confidence — consumed by Face-Aware Liquify, Select›Color Range's Detect Faces, and `image.detectFaces` (which reports faces to scripts AND AGENTS); plus liquify mesh-warping. **What photocraft cannot do**: draw a face from NOTHING — zero generation, zero construction, zero parametric people. It can only detect and warp EXISTING photos.

**The verdict**: the two lines are complementary, not competing. photocraft's CNN landmarks are exactly the measurement instrument this line lacked (three rounds of eye-position oscillation would have been one YuNet call); it is BSD-3-licensed plain Rust with no runtime deps — portable into compo's engine-rs as a `faceLandmarks` probe (the same pattern as the u2net matting integration). That port is the next measurement upgrade: CNN-grade landmark input for the Genesis construction, then the loop owner-draws/corrects closes even tighter. Craft lessons: the silhouette half-width uses the ELLIPSE profile (a round crown) while the height falloff uses the soft rim — different concerns; with side light the front-facing nose ridge correctly falls to ambient, so the acceptance assertion measures the lit-vs-shadow sides of the nose, not ridge-vs-socket.**Landing path (each stage probe-verifiable): (1) a face-construction template op (the Loomis geometry layer), (2) a value-render recipe (single-light planes + edge softness — the existing gradient/blur/brush ops carry it), (3) skin ramps + texture-brush semantics, (4) the end state = a parametric portrait engine (turn dials for people, turn dials for light). Asset retrieval is one material layer of this pipeline, not the north star itself. compo's manifest+ops is the same pattern in deterministic form — an agent writing op sequences IS Fable writing Three.js; our render vocabulary is the moat (sources: thenewstack.io/claude-fable-game-demos, techpowerup.com/354636, higgsfield.ai three-styles test, Zhihu 'devouring everything with code' analysis).

**LINE-ART STAGE CLOSED (2026-11-13 → 11-20; full retrospective at [docs/line-art-retrospective-2026-11-20.md](line-art-retrospective-2026-11-20.md))**: the replication line's first stage signed off — 8 days, 231 commits, ~29 generator versions, 8 cold-judge rounds, 3 trace architectures. The signed-off artifact: the generator's parametric features (photo-anchored) + the OWNER'S DRAWN strokes (jaw U-line, left-ear structure, chin correction) merged into one bitmap through the direct-edit workflow (owner draws on the correction layer → flatten → layer reset; merge script `demo/portrait-merge.ts`). **The one principle this stage exists to remember, relearned four times**: the owner's drawn line IS the spec and the program does mechanical work only — invented 11-13 (red-line annotation digitized), reinvented 11-16 (draw-detect-compare), 11-19 (trace replay), 11-20 (direct merge); each slide back into parameter-writing (the v28 vectorizer's 400 lines, the flood-clamp see-saws) cost days and was deleted within hours of the owner drawing one line. **The tooling verdict**: the detours (the value-render head, the template-polish rounds, the vectorizer) all came from using compo as a CANVAS API (paintStroke + parameters) instead of an IMAGE PROCESSOR (layers, masks, blend modes, levels); at the coloring stage this hardens into rules — color from photo samples + masks + blend modes + adjustment layers, the owner only expresses what is wrong, and bitmap surgery happens on a copy and is LOOKED at before it touches live (the mouth casualty: an erase box clipped the lower lip and was pushed before being looked at).

**COLOURING STAGE, ROUND 1 CLOSED (2026-11-20 → 11-24; full retrospective at [docs/coloring-retrospective-2026-11-24.md](coloring-retrospective-2026-11-24.md))**: the replication line's second stage — painting the photo without using one photo pixel (the photo is only ever READ for measurement). **The first attempt was thrown away**: seven "colouring steps" + two self-iteration rounds on the parametric render head and bitmap surgery came out as a stack of rectangular patches (cold judges 25–32). The rebuild (`demo/paint/`, five stages) is a measured painting: regions from the face parser at native resolution, every boundary snapped to the photo's luminance step along smoothed tracks (A); colour as each region's measured luma→rgb tone curve, stacked as flat layers masked by the cumulative share of a smoothed luminance field (C); features as measured shapes (E); brush strokes in the palette's own colours with measured directions (H); the line art reconciled with the paint, the owner's strokes kept (G). Calibration: mean per-pixel RGB difference skin 5.1 / hair 4.6 / cloth 2.6 (of 255). **Cold-judge history (likeness / features / craft, 100 each)**: 25–32 → 58 / 50 / 28 ("a filtered photo + sticker features + an outline") → 56 / 42 / 40 → 55 / 45 / 38 — a plateau. **The lesson this stage exists to remember**: colour fidelity is not painting. The tones were right long before the craft score moved, and what moved it was the presence of a hand (strokes, a line that tapers); what it could not move is the fine shape of the features — an eye painted from measured parameters is in the right place and is still not her eye. **Tuition paid**: lay every layer out alone before touching the composite (one layer-sheet located what days of fixing had chased); hand-picked colours drift systematically, a measured tone curve does not; read a field inside its region only; a boundary snapped per scan line is a comb (snap along tracks); a judge is a reader, not an operator (judges with a shell stalled 70 minutes — "这三个子agent，思考太久了"; a lean read-only judge on pre-cut sheets finishes in 4–11 minutes); a judge's estimate is a hypothesis (four of its claims were contradicted by measurement); a geometric rule shreds a hand-drawn line that lies ON an edge — the owner's ear outlines became dashes until the ear boxes were exempted; measure a flow on the region's own pixels (the photo's white cut edge turned the hair strokes horizontal within 30px of it); a crisp line exposes what a soft photo hides (smooth a tracked line well past its per-column truth); `updateLayer` with `clipTo: undefined` clears a stale clip (a clipped features layer silently lost its pendant). **Open**: the features' fine shape (the almond eye, the ears' inner structure) — the next step is not another parameter but the owner's hand on those few square centimetres, or a feature construction that is designed rather than traced; and folding the pipeline back into the Genesis op surface (native-resolution faceParse, tone-curve layers, measured strokes). The owner's line-art-stage rule held again, in colour: the owner's strokes (the jaw, the left ear) are the spec, and where a rule of mine cut them, the rule was wrong.

**COMPO'S ITERATION LIST FROM THE REPLICATION LINE (2026-11-24; the audit at [docs/compo-iteration-list-2026-11-24.md](compo-iteration-list-2026-11-24.md))**: the owner named the line's purpose — finding what the software should get better at — and the answer was audited on BOTH surfaces (read in the tree at 8e26d60, file and line in the doc), not from the agent's side alone. **What the line used**: the final toolkit (3,050 lines) calls five ops, all storage (`updateLayer`, `importImage`, `addLayer`, `removeLayer`, `setMask`); none of the 56 ops that produce pixels is in the painting, and the features stage has 127 lines of raw 2D-context calls. compo was a reliable document format, transaction engine and compositor (no wrecked document in about 280 commits) — and not the imaging and measuring toolbox the work needed. **Where the surfaces stood**: the editor is ahead of the agent on masks (a full selection toolkit and 选择并遮住, with no op for the refine chain); the agent cannot look (`compo_render` is whole-document only and returns no image); neither side can measure (no histogram anywhere, not even in Levels and Curves; `compo_probe` is points and rects); neither has a linked reference comparison. **The row an agent-side list cannot see**: with the document open in the editor, the owner's unsaved edits and an agent's write are reconciled per document, all or nothing, and a reload clears the undo history; the layer lock binds 13 brush-type ops but not `replaceImage`, `removeLayer` or `updateLayer`. Verified: a clip cannot be released over JSON. **The list**: P0 look, measure, the missing mask ops, apply receipts and dry run; P1 locks with provenance, per-layer reconciliation, correction as a protocol; P2 tone bands as layers, strokes from a direction field, recipes and snapshots, instance guards, the face-parse model shipped. **Acceptance**: the replication line re-run through compo instead of around it, and the portrait as a task-corpus card.
>
> **A/B measurement (2026-11-13, run by the owner)**: the same brief (shopping-betrayal shock) through both routes — the compositing route failed (free CC archives carry no emotion-photo category; a collage cannot synthesize the specific frozen moment), while the owner's single free-GPT generation landed it (expression, gaze line, the hand actually held, real street — only fuzzy fingers and a real brand mark as nitpicks). The measurement confirms: photoreal narrative belongs to generation, precise design to composition (same-day TASK 03 milk-tea poster as the zero-typo exact-price counterpoint). The hybrid — a generated photo as one asset op under the deterministic engine's text/brand layers — is the product direction.
>
> **Landing snapshot (2026-11-12)**: gap 1 → the `compo_asset_search` /
> `compo_asset_import` MCP tools (Openverse verified live) + the local
> cache library + credits.json; gap 3 → `paintProcedural` (six procedural
> backgrounds, byte-identical across engines); gap 2 → format v12 the
> document timeline (`setTimeline`/`setKeyframes`/`along` path riding/
> easings/GIF+APNG export/`render --frame`, 5 frames 0 delta across both
> engines, scripts/timeline-parity.mjs); gap 4 → `alignLayers`/
> `distributeLayers`/`setSwatches`/`paletteApply` (cross-engine parity
> PASS). Recorded follow-ups: the native APNG encoder (TS authoritative
> for now), the Rust MCP surface mirroring the asset tools, manual pages
> for the timeline, font/template assets (licensing = a packaging
> decision).

## The thesis

Text→image / image→image / code-drawn imagery / animation with **ZERO
generative-model calls** (no APIs, no local models): the LLM agent
supplies **structure and retrieval**, the web supplies **raw assets**
(free), compo supplies **pixels** (deterministic layered compositing).
Outputs are layered and editable, byte-reproducible, probe-verifiable,
zero marginal cost.

## Research findings (three 2026-11 surveys)

### The essence: distribution sampling vs program synthesis

| Dimension | Model generation (sampling) | Code drawing (program synthesis) |
|---|---|---|
| Representation | pixels; semantics implicit in weights | structure (scene graph / layer tree); semantics explicit |
| Who decides pixels | the model samples; unexplainable | the engine computes deterministically; byte-reproducible |
| Iteration | re-sample / global re-edit; everything moves | change one parameter, re-render locally, zero disturbance |
| Text | Latin solved; CJK long-form 75–90% | perfect (real fonts, per-character editable) |
| Count / position | hard failure (measured: 4 objects reported as 6) | guaranteed by coordinates and engine layout |
| UI / charts | garbled labels + fake data; concept art only | home turf (declarative syntax + deterministic layout) |
| Brand assets | cannot reuse vector logos exactly | reused as-is |
| Photorealism | solved (their moat) | impossible in principle |
| Determinism | same seed + same prompt ≠ same image | bit-level diffable, regression-testable |
| Output | flat bitmap | layered by construction |
| Cost | $0.02–0.21/image, 6–16 s, linear pricing | render marginal ≈ 0; edits free |

A generative model answers "**what does this look like**"; code drawing
answers "**what is this**". Human creation in Photoshop was always the
third road: **structure (the layer tree) + provenanced assets**.

### Where generative models structurally fail (= this track's opportunity surface)

Engineering problems that keep improving: short CJK text (GPT-Image-2
claims ~90%), multi-turn consistency (GPT Image 2.6's headline), discrete
resolution tiers. The structural ones:

1. per-pixel editability — change one element ≈ re-sample;
2. determinism — same seed + prompt does not guarantee the same image,
   silent model upgrades change outputs (multiple official-forum/GitHub
   reports); production pipelines cannot depend on it;
3. exact geometry / counts / coordinates (GenSpace / MMSI / SenseNova
   measurements);
4. UI / charts / data graphics — industry consensus: concept mockups only;
5. exact reuse of vector brand assets;
6. true semantic layers — Seedream 5.0 Pro's "layered export" is post-hoc
   decomposition (2–20 transparent PNGs), not semantic layers;
7. linear marginal cost + unresolved copyright of pure AI output.

Capability snapshot (2026-11, Artificial Analysis): closed-source leader
GPT Image 2.6 (Elo 1262, autoregressive); Nano Banana 2.1 $0.034/image;
Seedream 5.5 (DiT) $0.02/image best value; open-source leader FLUX line
Elo 1067 — a ~200 gap. **Photorealism is solved — that is their moat,
not our battlefield.**

### How humans created before models (the PS playbook = this track's spec)

The truth of photobashing is "two carrots as legs": the creativity lives
in the **search query** and the **retouch chain**, not in pixel sampling.
Every pixel a human used was provenanced: photographed, stock, hand-painted,
3D render passes, procedural (noise / node graphs) — none of it sampled.

| Retouch step | compo today |
|---|---|
| cut the subject out | setMask family + u2net matting (native CPU inference, bit-identical) ✓ |
| build the background | paintGradient (linear/radial multi-stop) ✓ |
| composite | blend modes + masks + clip/clipFold ✓ |
| unify (grade / light) | adjustment layers + lens-effects/icc ✓ |
| typography | text layers (canvas+Skia dual raster) ✓ |
| retouch | ten brush tools + liquify (14 tools) + heal (PatchMatch) ✓ |
| **retrieve assets** | **missing — the first thing this track adds** |

PS's proto-programming (actions = macros, smart objects = function calls,
adjustment layers = non-destructive parameters) is the ancestor of
manifest+ops; compo already reads atn/asl/PSD — three decades of human
programmatic-craft heritage, directly absorbable.

### Single image: the three current routes

- **(a) End-to-end models**: GPT Image 2.6, Nano Banana, Grok Imagine,
  Seedream, Midjourney (no API); open FLUX.2 / FLUX 3 Klein,
  Qwen-Image (best open CJK), Z-Image Turbo (8-step distillation).
- **(b) Design products wrapping models**: Canva (Magic Layers splits
  generated art into editable layers), Gamma (100M users / $100M ARR),
  Microsoft Designer, Adobe Firefly.
- **(c) Code drawing**: v0/Lovable/bolt (HTML→screenshot; Lovable 8M
  users / $200M ARR), Recraft (native SVG), Mermaid/ECharts,
  Paper2Poster (NeurIPS 2025: parser→planner→renderer→editable pptx),
  Claude artifacts / GPT Canvas.

Applicability matrix: text-heavy posters / UI / charts / brand → (c);
photoreal / painterly → (a); mass templates → (b). Academically mapped
failure modes: **layout must go to the engine** (LLM-hardcoded coordinates
overflow and overlap); pure LLM SVG lacks artistry (Chat2SVG needs
diffusion refinement); understanding > generation > editing in difficulty
(SVGenius).

compo's position = a strengthened (c): the rendering vocabulary is
**PS-grade pixel compositing**, not HTML/SVG grade — closing half of the
code route's biggest gap (materials and light).

### Animation: the essence is "structure as a function of t"

Generative video (Veo 3.1 / Kling 4.0 / Runway Aleph; Sora shut down
2026-03 — $1M/day unsustainable) hard limits: temporal drift/flicker
unsolved, exact trajectories and easing unspecifiable, editing one element
≈ regeneration, non-deterministic, text/UI animation a disaster zone,
8–30 s ceilings, linear cost.

The structure-first stack is going all-in on agents (industry validation
of this thesis): AE Creative Agent (MAX 2026, writes expressions), Remotion
official Agent Skills, LottieFiles Motion Copilot + Creator MCP, Rive,
Spine/Live2D. Structure-first treats animation as a **parameter sweep**:
deterministic, editable, re-render free.

compo today: `setLayerAnimation` (format v7) is a **frame-as-asset** GIF
timeline (each frame a separate file + delayMs); encodeGif + the SS
supersampling pipeline are verified; **the keyframe/tween/easing/path
model is missing** — the time dimension is this track's core core-raise.

### Industry convergence validates the thesis

Seedream 5.0 Pro layered export (post-hoc decomposition, not semantic
layers), GPT Image 2.6 SVG/markup editing layers, Canva Magic Layers
splitting art into layers, gpt-image absorbed by Adobe/Figma/Canva as an
editor asset source — generation and structure are converging from both
sides; "**structure is the agent-native representation**" is confirmed by
industry behavior. This track has the wind at its back.

## Settled decisions (owner, 2026-11-12)

1. **Track name: the Genesis track (无中生有线).**
2. **Zero generative models anywhere** — no APIs, no local models.
   Free is the top requirement.
3. **The web is the asset library**, in three tiers —

   | Tier | Sources | Cost | Status |
   |---|---|---|---|
   | ① keyless CC0/public-domain | Openverse (700M+ CC works aggregated), Wikimedia Commons, Met/Smithsonian (public-domain art = a texture/pattern goldmine) | 0, no account | **verified on this machine** (Openverse works as-is; Wikimedia reachable, queries need gsrnamespace=6) |
   | ② free-key APIs | Unsplash / Pexels / Pixabay free tiers | 0 (free key registration) | addable |
   | ③ login delegation | sites without APIs (Qiantu/Zcool/Pinterest etc.), browser automation + the user's own account | the user's own membership | workflow form |

4. **Legal red lines**: login delegation stands clean (the user handing
   over the account = user authorization; the agent is an errand runner
   with the same legal standing as a human assistant); no watermark
   bypass, no paywall circumvention, no redistribution of raw assets,
   license metadata travels with the asset (CREDITS sidecar). No plain
   scraping (Google Images et al.) — legally dirty, and unnecessary once
   tiers ① ② exist.
5. **Local asset cache**: download once, reuse offline for free. Compatible
   with the "no runtime downloads" hard floor: install-and-run stays fully
   offline; the asset line is an optional capability layer (same standing
   as the ML models), degrading to the cache when offline.
6. **Transparent-PNG first**: cut-out assets are semi-finished products
   (Qiantu's whole category exists because of this need); search-query
   craft is the agent's job
   ("carrot isolated white background side view").

## The gap list (launch checklist)

1. **asset MCP tools**: `asset_search` (keyword + size/orientation/license
   filters) / `asset_import` (download → optional matting →
   `addLayer.imageSource` → provenance into CREDITS) + the cache library.
   The biggest current gap.
2. **The time-dimension core-raise**: keyframes/tween/easing/path
   animation, upgrading setLayerAnimation from "frame = asset" to
   "frame = a function of t", rendered into the existing encodeGif;
   APNG/WebM export. Prerequisite for the animation pilot.
3. **Procedural asset op family**: noise/texture/pattern/light-leak —
   zero-dependency in-engine backgrounds, complementing web assets
   (the offline fallback).
4. **Layout assets** (fonts/palettes/templates as data) — deferred.
5. **Layout affordances** — probe is enough to start; deferred.

## Pilot cases (launch validation)

| Pilot | Baseline | Acceptance |
|---|---|---|
| Chinese text-heavy poster | same-brief gen API image | zero typos, probe-verified, one-layer edit re-renders with zero disturbance, byte-reproducible, ¥0 cost |
| N-frame animated sticker GIF | same-brief i2v | no drift, edit one element without regenerating the rest, zero marginal cost (needs gap 2 first) |

Pilot ① is hittable with today's capability (assets via gap 1's
pipeline); pilot ② depends on gap 2.

## Positioning and honest boundaries

$0.02–0.21/image, 6–16 s, non-deterministic, every edit re-paid vs the
asset line at ¥0, deterministic, editable, probe-verifiable, zero
marginal after the cache.

**Photoreal "from nothing" is out of range** (unless a generative model
is someday demoted to one asset op — generative fill's position in
Photoshop). This track's battlefield = the design-image segment: text,
geometry, layout, brand, charts, UI, infographics, motion stickers —
the generative models' systematic failure zone, and their principled
dead end.

## Sources (2026-11 surveys)

- [Artificial Analysis image leaderboard](https://artificialanalysis.ai/image/leaderboard/text-to-image)
- [Seedream 5.0 Pro layered export](https://seed.bytedance.com/en/blog/beyond-generation-it-understands-design-introducing-seedream-5-0-pro)
- [GPT Image 2.6](https://openai.com/index/introducing-images-2-6) /
  [Nano Banana Pro](https://blog.google/innovation-and-ai/products/nano-banana-pro)
- [StarVector (SVG generation)](https://starvector.github.io) /
  [the pelican SVG spatial benchmark](https://simonwillison.net/2025/Nov/25/llm-svg-generation-benchmark)
- [Design Arena (code-drawn UI leaderboard)](https://designarena.ai) /
  [Paper2Poster](https://github.com/paper2poster/paper2poster)
- [Canva Visual Suite 2.0 (Magic Layers)](https://www.businessworld.in/article/canva-unveils-visual-suite-20-doubles-down-on-ai-powered-tools-for-individuals-teams-and-enterprises-553563)
- [Sora (shut down 2026-03)](https://en.wikipedia.org/wiki/Sora_(text-to-video_model)) /
  [Runway Aleph](https://runway.com/research/introducing-runway-aleph)
- [Remotion Agent Skills](https://www.remotion.dev/docs/ai/skills) /
  [LottieFiles AI](https://lottiefiles.com/ai) /
  [AE Creative Agent](https://www.awn.com/news/adobe-brings-ai-agents-after-effects-premiere-adobe-max-2026)
- Spatial/counting benchmarks: [GenSpace](https://arxiv.org/html/2505.24870v2) /
  [ImagenWorld](https://tiger-ai-lab.github.io/ImagenWorld) /
  [SVGenius](https://github.com/ZJU-REAL/SVGenius)
- Asset sources: [Openverse API](https://api.openverse.org/v1/images/?q=carrot&license=cc0) /
  [Wikimedia Commons API](https://commons.wikimedia.org/w/api.php)
