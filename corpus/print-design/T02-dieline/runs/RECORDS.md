# RECORDS — T02 包装刀线版 执行记录

## 2026-11-15 — run 1: **FAIL 32/54 → PASS 53/53**（三级梯）

- The direction's packaging flat: the straight tuck-end box
  (W80×D50×H120 mm) declared in px at 150dpi, the dieline vocabulary
  per the Catalpha conventions (cut solid magenta / crease dashed,
  spot-color separation), the dimension labels as ENGINE TEXT LAYERS
  on the void's bare stock, the panel artwork from the direction's
  registered acrylic pack (the front = mercury-rising inverted, the
  sides = summer-harvest fills), the navy brand field bleeding past
  every outer cut.
- **Ladder rung 1 — instrument design (32/54):** the first measures
  were areal shares in a ±3px band: a 3px line in a 7px band caps at
  ~43% regardless of being drawn — the clause measured the BAND, not
  the line. Re-designed to PRESENCE per step (any hit within ±2px):
  solid ≈100%, dashed 12/8 ≈60%, absent 0% — the vocabulary became
  measurable at real thresholds.
- **Ladder rung 2 — the color collision (skill):** the crease was
  declared industry-cyan; the front panel's inverted-teal is the SAME
  family — the crease at the panel boundary read 89% "cyan" from the
  artwork ink alone. Re-declared to industry-blue [0,60,220] at the
  card level (the collision is a DESIGN constraint, declared in
  TASK.md).
- **Ladder rung 3 — the outline chain (skill, the deep find):** cuts
  1/2/7 read 0% presence. Pixel-probing the ASSET showed the
  horizontal cut edges were NEVER DRAWN: the polyline plotted only
  consecutive END points, so corner-to-corner strokes ran as
  diagonals ACROSS the flaps — every horizontal run skipped. Fixed by
  stroking each segment individually (round caps). Two semantic
  errors surfaced with it: the void's bottom edge is the front's top
  FOLD (not a cut — re-filed into the creases), and the tuck fold is
  the horizontal y=118 (not a vertical at x=1151 — that line is the
  closure's left CUT, one of the two internal slits). Two more: the
  front/side panels border only folds → they carry NO bleed (their
  oversize bands were painting teal into the void); the labels had
  landed on the orange artwork → re-stacked on the void's bare stock
  (annotations live on stock). The side fingerprints needed
  box-averaged source sampling (0.2× minification vs nearest-point).
- Final PASS 53/53, all clauses at real thresholds; self-inspection
  (the unattended gate, at the human clause's rigor): the flat reads
  as a production dieline — the vocabulary unambiguous (solid
  magenta vs dashed blue), the panels plotted from the declared
  dimensions, artwork registered per panel, the kraft-box reference
  judged as the fold target. Honest deltas: the flaps are plain navy
  (solid brand color — a real convention), the prod line is low-
  contrast on the bright teal (fine-print read). OWNER REVIEW
  WELCOME — the gate judgment is the run's own.

## The ladder 评级

- 包装刀线版：**PASS** — the print-production vocabulary (cut/crease/
  slit/bleed/void/safe) declared, drawn and instrumented per segment.

## Lessons (standing practice)

- **Measure PRESENCE per step, not areal share**: a thin line inside
  a sampling band dilutes to noise; "did the line's ink appear at
  this step" measures the vocabulary at real thresholds.
- **A declared chain must plot every segment**: consecutive-endpoint
  polylines silently skip runs when segments are L-shaped — probe the
  ASSET, not just the render (the asset probe separated "not drawn"
  from "drawn but blurred" in one step).
- **Vocabulary colors must not collide with the artwork family**: the
  crease color is a spot-color declaration — picked against the
  panels' own palette, declared in the card.
- **Bleed follows cut edges, not panels**: an all-fold panel carries
  no bleed; oversize bands paint over voids and neighbors.
