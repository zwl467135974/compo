# T02 — 包装刀线版 (the packaging dieline flat)

The direction's SECOND card — the packaging FLAT at print discipline:
a straight tuck-end box (W80 × D50 × H120 mm) as a teaching-flat —
panels by coordinates, the dieline vocabulary (cut = solid magenta,
crease = dashed cyan, the Catalpha conventions), bleed past every
outer cut edge, the bare-stock void where material is removed, the
front/back/side panels carrying the direction's registered acrylic
artwork, and the dimension labels as ENGINE TEXT LAYERS. The kraft
box photo is the craft target (what the flat folds into); the flat
itself is the deliverable.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the direction's registered acrylic pack
  (`materials/raw/`) + the kraft-box reference
  (`materials/reference/kraft-box-ref.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — the bleed canvas
  1660×1571 (the flat 1623×1535 + 18px bleed margins)
  + `flat-spec.json`

## Design 设计 (declared)

- The flat 1623×1535 px (275×260 mm @150dpi) at page (18,18); the
  canvas IS the bleed box. mm→px table declared in the spec.
- Horizontal: glue 89 | side D 295 | front W 472 | side D 295 |
  back W 472. Vertical: tuck 118 | closure row 295 | body 709 |
  bottom row 295 | tuck 118.
- Cut outline: the full tuck-end silhouette (the simplified
  rectangular-flap structure, no undercuts) + the two internal slits
  (the closures' cut edges) — solid magenta [236,0,140] 5px. Creases:
  the four body verticals + the body horizontals + the front's top
  fold (the void's bottom edge is a fold, not a cut) + the two tuck
  folds — dashed BLUE [0,60,220] 4px, 12/8. (The industry cyan was
  ruled out at declaration: the artwork's inverted-teal is the same
  color family — the crease signature would collide with the panel
  ink; blue keeps the vocabulary separable.)
- Artwork: the navy base field bleeds past EVERY outer cut (the print
  rule); the void and the glue-flap envelope are carved back to bare
  stock. The front = the inverted-teal acrylic (mercury-rising,
  declared invert recipe) + white type (brand 2 lines + product
  line); the two side panels = summer-harvest fills; the flaps read
  solid navy (the brand field). The front/side panels border only
  folds — they carry no bleed by design.
- Dimension labels: 「80 mm」「50 mm」「120 mm」 as engine text layers,
  stacked on the VOID's bare stock (annotations live on stock —
  conventional and instrumentable).

## Acceptance 验收 — `accept/flat.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1659×1571 |
| 2 | cut ink | solid magenta present ≥60% of steps per cut segment (±2px band) |
| 3 | crease ink + dash | blue presence in [30%,85%] per crease segment (solid ≈100% and absent 0% both fail — the dash character measured) |
| 4 | per-segment bleed | at +16px outside (within the 18px band): 'ink' segments non-white ≥85%, 'stock' segments white ≥85% |
| 5 | void stock | white ≥95% in the declared core (the label strip excluded) |
| 6 | front fingerprint | the front window vs mercury-rising THROUGH the declared invert, box-averaged, \|Δluma\| mean ≤12 |
| 7 | side fingerprints | two windows vs summer-harvest mapped, box-averaged, mean Δ≤14 |
| 8 | type + labels ink | the brand window ≥5% white; each label window ≥2% dark |
| 9 | safe | the brand block inside the front panel's 71px (12mm) safe inset |

Human clauses: the flat reads as a PRODUCTION dieline at a glance —
the cut/crease vocabulary unambiguous (solid vs dashed), the panels
plotted from the declared dimensions, the artwork registered per
panel with honest bleed; the kraft-box reference judged side by side
(the flat folds into that box).

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
