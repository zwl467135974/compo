# The line-art stage retrospective (2026-11-13 → 11-20)

[English](line-art-retrospective-2026-11-20.md) | [中文](line-art-retrospective-2026-11-20.zh-CN.md)

The Genesis replication line closed its first stage — the line art — by
the owner signing off through direct drawing. This is the full
retrospective: 8 days, 231 commits, ~29 generator versions, 8 cold-judge
rounds, 3 trace architectures. Written for the next stage's self: these
lessons were already paid for in blood; do not pay for them again.

## Scale

| Date | Commits | The day's main line |
|---|---|---|
| 11-13 | 20 | stage ① construction template → ② value render → ②.5 coloring attempt → first calibration + red-line annotation digitized |
| 11-14 | 53 (peak) | the melon-seed face curve, chin-length rounds, per-row measurement |
| 11-15 | 41 | template polish (beauty light / big eyes / nose) |
| 11-16 | 35 | YuNet landmarks, the draw-detect-compare standing loop, bezier pen lines, the C5 verdict, faceread |
| 11-17 | 27 | the pivot: master workflow declared, L1 line-art layer opens, the slash-bug hunt begins |
| 11-18 | 22 | L1 lands, cold-judge rounds, ONNX face-parse, canvas grows to 1424×1796 |
| 11-19 | 17 | v24-v26, iris pixel-level alignment, the owner draws the complete outline → v27 full trace replay |
| 11-20 | 16 | v28 vectorizer (~400 lines) → "it keeps getting worse" → **the turn: direct merge** → chin/mouth/ear, signed off in one day |

## One principle, independently relearned four times

**"The line the owner draws IS the spec; the program does mechanical
work only."**

1. **11-13**: the owner draws a red-line jaw annotation on the overlay →
   we digitize it into anchors (the correct loop, invented on day one);
2. **11-16**: the draw-detect-compare standing loop (invented again);
3. **11-19**: the owner draws the complete outline → we build the trace
   replay pipeline (third time — and it starts sliding: replay ≠ read);
4. **11-20**: the owner draws a chin U-line → merged straight into the
   line art (fourth time — finally without re-inferring parameters).

Every time the owner flagged a new problem, our first reaction was
"teach the generator" — write parameters, tune clamps, swap algorithms —
instead of "you already drew it; read it". Why this kept happening is
worth memorizing: **new feedback triggers the urge to teach the program,
when the correct urge is to trust the canvas.**

## Each arc: right and wrong

### What survived
- **Measured anchoring**: YuNet / the iris detector / dark-run scans
  gave the feature geometry — measured, not guessed — and still backs
  every render after v29;
- **The document layout**: big canvas, photo base, line-art layer,
  correction layer on top — the foundation of every later stage;
- **The live view** (compo watch): the owner watching while drawing;
- **applyOps atomicity**: 8 days of heavy document churn, zero wrecks;
- **The direct-merge workflow**: owner draws → merge → layer reset →
  git commit, zero ambiguity, revertible at every step.

### What sank
- **The value-render head (stage ②)**: analytic height field + Lambert —
  lovely engineering, mostly abandoned after the pivot to photo
  replication;
- **The stage ②.5 first coloring attempt**;
- **The dozens of template-polish commits** (11-15/16) — polishing a
  GENERIC face while the goal was always THIS photo;
- **The v28 vectorizer** (thinning / diagonal collapse / spur pruning /
  skeleton graph walks) — once the merge workflow landed, unneeded
  within a day;
- **About half of the 8 cold-judge rounds** — judging how well the
  PROGRAM draws, when one owner stroke is the ultimate verdict.

### Three typical parameter-fighting incidents
1. **The diagonal slash**: rounds of symptom-chasing (strands, sweep,
   clamps) before finding that `tipR` closed the chin arc to the TEMPLE —
   one wrong endpoint index masquerading as ten rendering diseases;
2. **The arch/jaw flood leaks**: closing radius 7→16 fixed the arch and
   broke the neck, then a running clamp fixed the neck and squashed the
   chin tip — four rounds of parameter see-saw;
3. **The mouth casualty**: an erase box that reached the lower-lip rows —
   bitmap surgery without checking what else lives in the zone.

Common root cause: **we kept approximating a fact the owner could
express in one stroke with ever-more-complex program behavior.**

## Working rules for the next stage (coloring)

1. **The owner only expresses "what's wrong"**: drawn on the correction
   layer; the program does mechanical work (merge/reset/export);
   never re-infer parameters from a drawing and regenerate.
2. **Color from the photo, not from drawing**: skin bases sampled from
   the photo + levels/blur; regions masked (luma/shape), never painted
   as regions.
3. **Blend modes for transitions; adjustment layers + masks for
   reversibility**; do not bake into pixels.
4. **Bitmap-surgery safety**: work on a copy, LOOK, then push to live;
   check what else lives in the zone before erasing; commit every step.
5. **Stage gates**: position → color → light; each gate judged by the
   owner on the live view.

## The signed-off artifact

- The line art = generator parametric lines (photo-anchored features) +
  owner-drawn strokes (the jaw U-line, the left-ear structure, the chin
  correction) merged into one bitmap;
- Full history in git (fda54fd chin fix, 994b221 mouth restore,
  d2d3346 ear merge);
- The coloring stage starts from `demo/portrait.compo` (line-art layer
  locked, correction layer empty).
