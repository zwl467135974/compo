# Field Findings — agent paints game-asset details with compo (2026-11-16)

> Source: a production test from the roguelike-build game project. Task: an agent, using pure
> ops (no generative model, no external asset paste), adds detail to a code-rendered knight
> frame (256×192 logical / 1024×768 @4×) — armor panel seams, engraved lines, rivets, edge
> wear, surface grain. One 37-op batch + render + layer-toggle bisect. This is the strict
> fix-list for scheduling; every item carries repro and evidence line numbers.
>
> Verdict first: **the core painting chain works** (strokePath line quality, live masks,
> probe/bisect loop are all good). The gaps concentrate in "headless agent workflow paths"
> and "brush engine depth".

## P0 — blocks the headless agent workflow

### F1 `addLayer` cannot create a blank paint layer

- Observed: `addLayer` without `imageFile`/`imageSource`/`text` throws; an agent has no
  "new empty layer, start painting" path.
- Evidence: `src/ops.ts:731`; the addLayer case has exactly three materialize paths (image/gif/text).
- Workaround used: hand-wrote four 1024×768 transparent PNGs to disk and imported them via
  `imageSource` — breaking the "ops are the only mutation surface" purity.
- Impact: a headless agent must touch the filesystem before painting can begin. Under
  strokes-as-data (v13), a blank canvas layer should be a first-class citizen (tiled raster
  store materializes on demand anyway).
- Fix: let image layers omit `imageFile` (lazy raster), or add an `addPaintLayer` sugar op.

### F2 v13 `brush` spec is fully rejected on the TS headless path

- Observed: any `strokePath` with a `brush` field throws "renders only through the native
  engine — run it via the native CLI/MCP".
- Evidence: `src/ops.ts:1823`.
- Impact: the newest stroke semantics (stylus channels, strokes-as-data replay) are unusable
  from the TS CLI/MCP agent surface; this run fell back to legacy fields
  (tool/size/hardness/opacity/color). Engine parity "by construction" is only half-true for agents.
- Fix: CLI/MCP entry detects native-engine availability and forwards automatically (error
  message should include the one-liner to switch), or the TS side validates the spec and
  queues a native job.

### F3 `paintProcedural` ignores destination alpha — opaque noise over the whole rect

- Observed: grain landed on the entire canvas including transparent background; a
  transparent PNG turned grey at overlay 0.18. Only rescued by a `setMaskSource` live mask
  (samples the source layer's alpha).
- Evidence: `src/ops.ts:2513` + this run's `paint1.json`; before/after renders archived in
  roguelike-build `docs/art/pilot/compo-paint/`.
- Impact: texturing a non-rectangular subject is the highest-frequency painting move there
  is; the default behavior silently pollutes, and the `setMaskSource` incantation is undocumented.
- Fix: add `alpha: 'preserve' | 'overwrite'` (default preserve: procedural pixels only land
  inside the target's existing alpha); at minimum document the recipe in the op comment.

## P1 — painting quality and efficiency

### F4 no image/texture brush tips (38-item list #6)

- Evidence: `TipParams = {diameter, hardness}` (`src/paint/stroke.ts:16`); no image tips anywhere.
- Partial mitigation confirmed: `strokePath tool:'stamp'` + `pattern` works headless (not
  exercised this run; placement precision TBD) — a substitute, not an equivalent (no dynamics,
  no path-following deformation).
- Impact: scratches/brushed-metal/weave "painterly" surfaces must be faked with layered
  stacking — 3-5× the ops and iterations.
- Fix: image tips in `TipParams` (tile/anchor/rotate-along-path first). Serves human and
  agent painters with the same investment.

### F5 no flow separate from opacity (#10)

- Evidence: opacity is a whole-stroke cap; no flow anywhere. The GUI copy claims a flow
  slider the code doesn't wire (paint-direction list already flags the oversell).
- Impact: glaze/gradual build-up needs N low-opacity strokes; stroke-store size and replay
  cost grow linearly.
- Fix: `flow` as a per-dab density multiplier (multiplied with pressure/opacity); fix the GUI copy.

### F6 no taper (#4)

- Evidence: zero taper code in the repo.
- Impact: decorative tapered strokes (blade light, trim ends) need multi-segment
  variable-width paths — 3-4× the ops.
- Fix: `taper: {in, out}` easing width along the path — two numbers on the agent side.

### F7 no brush preset system (#11)

- Observed: every strokePath spells out the full parameter block; 25+ repeated parameter
  sets across this run's 37 ops.
- Impact: cross-op style consistency rests on discipline; manifest bloat.
- Fix: named preset store before .abr import — under strokes-as-data a preset is data and
  belongs in the manifest naturally.

## P2 — game-asset pipeline integration gaps (compo × rig workflow)

### F8 no tooling to carry strokes/layers across animation frames

- Observed: the same detail stroke set must re-render on every rig frame (offset/rotation
  following bones); today an external script must generate per-frame op batches.
- Suggestion: `transformStrokes` (translate/rotate a paint layer's stroke records) or a
  layer-group transform — dovetails with the v12 keyframe timeline.
- Note: this may belong in the roguelike integration layer instead; filed here because
  "strokes-as-data × skeletal animation" is a natural extension of the painting direction.

### F9 procedural-family documentation gaps

- Observed: `paintProcedural` colorA/B alpha semantics and its composite mode against
  destination pixels are undocumented; `setMaskSource` as the required prefix for
  "texture a transparent subject" has no documentation hint.
- Fix: op comments on paintProcedural/definePattern/stamp(pattern) get the
  "transparent-subject workflow" recipe (grain → setMaskSource → blend/opacity, three lines).

## Verified working — please don't regress

- `strokePath` legacy fields (tool/size/hardness/opacity/color/points) + brush engine soft
  edge quality — the seam/wrap-line results beat Graphics-style direct drawing
- `setMaskSource` live masks (v4) — the save of this run, semantics correct
- Educational validation errors (the points-format error taught the correct shape inline)
- validate→apply atomicity; probe + layer-toggle bisect debuggability

## Disposition (2026-11-16 — merged into paint-direction; P0 LANDED)

P0 shipped same-day: F1/F2/F3/F9 fixed under `test/paint-p0.test.ts`
(blank-layer first-class citizen, native forwarding byte-identical to the
`apply` path, alpha-preserve grain, the recipe in the manual —
capabilities/headless-painting).

Every finding has a landing slot in [paint-direction](paint-direction.md);
**P0 exists because of this report**. The face-realism track (Genesis
stage ③ / the C5 impasto gate) consumes the same raises — one engine
raise serves the game-asset painter, the human painter and the face
pipeline.

- F1 → **P0.1** blank paint layer — LANDED (the op materializes the raster; the caller touches no filesystem)
- F2 → **P0.2** native-engine forwarding — LANDED (`compo-rs paint-stroke`, the one shared v2 core; byte-identical to `apply`)
- F3 → **P0.3** `paintProcedural` `alpha: 'preserve'` — LANDED (default preserve)
- F4 → **P1.3** tip model v2 — Genesis stage ③'s texture-brush semantics are the same work
- F5 → **P1.2** dynamics channels (flow per PS semantics)
- F6 → **P1.2** taper in/out
- F7 → **P3.2** preset library + `.abr` (presets are manifest data under strokes-as-data)
- F8 → **P4.2** part-local coordinates riding transforms; per-rig-frame batching may live in the roguelike integration layer
- F9 → **P0.4** the transparent-subject recipe — LANDED (capabilities/headless-painting, en/zh + format.md op rows)
- "Verified working" → regression guards (the don't-regress list)

## Repro

- Project: `D:/work/_knight_compo/knight.compo` (1024×768, v13+, base + 4 paint layers)
- Op batch: roguelike-build `docs/art/pilot/compo-paint/paint1.json` (37 ops)
- Visual evidence: roguelike-build `docs/art/pilot/compo-paint/*.png` and
  `docs/art/绘制优先2.0管线.md` §6b
