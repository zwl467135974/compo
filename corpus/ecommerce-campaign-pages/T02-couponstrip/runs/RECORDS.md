# RECORDS — T02 coupon strip 执行记录

The ladder, dated runs, verdicts, and attribution (the quality bar:
route honesty — what actually ran, what actually failed).

## 2026-11-11 — materials day 素材日

- Real tutorial source found and registered: the chinaz e-commerce
  coupon template (电商优惠券模板PSD #191025345362), downloaded without
  login (1.9 MB RAR → 1035×1551 PSD, 393 layers). The PSD proved
  FAKE-LAYERED (every layer record 0-area; pixels only in the composite)
  → geometric segmentation + field keying (ISSUES #1): 11 alpha elements
  (6 ticket/marquee styles + gold-pouch column + one decorative
  chain-blob, ISSUES #2). The composite doubles as the acceptance
  reference. All registered (MATERIALS.md + SHA256SUMS, commit 6f44f3c).

## 2026-11-11 — run 1: R2 draw (first render)

- Route: gen-strip.mjs draw → apply → render → accept/strip.mjs
- Verdict: **FAIL 12/30** — the failures decomposed by probing (not
  guessing):
  - the page field rendered BLACK — `importImage fill` only STAGES
    pixels (format.md 611); no layer referenced them. My misread →
    skill defect, fixed by adding the bg layer (ISSUES #4)
  - the notches read (62,0,0), not field — the engine drop shadow's
    occlusion semantics FILL a notched silhouette's holes with shadow
    (physically consistent: through the hole you see the shadow behind
    the layer). PS-consistent, so NOT an engine defect — a DESIGN
    convention: flat notched modules don't take layer shadows. Shadow
    removed from the design; engine-finding recorded (ISSUES #3)
  - the dash clause read one continuous 130px run — instrument defect:
    the tear line sits ON the body, so gaps show the body gradient, not
    the field; the predicate now classifies against the DECLARED
    gradient red at each row
  - badge share 8% — instrument defect: `hsvHue` wraps to 0..360 so a
    [−8,14] band never matches (badge red is 355°); cyclic `inHue` +
    chroma guard (grays hand back h=−1)
  - bottom gradient band Δ62 — the sample band sat on the threshold
    line's white text; moved to the right field
- Deliverable: runs/2026-11-11-draw-r1/ (superseded)

## 2026-11-11 — run 2: R2 draw

- Verdict: **FAIL 27/30** — badge Δ18 (the mean mixed antialiased
  badge×field/body ring pixels) and t2's dash gaps broken (10,7,23…):
  the ¥120 amount at 64px CROSSES the tear line — a REAL design defect
  the instrument caught (the real templates never let type cross the
  dash). Fixed by value auto-fit (52px for 3-digit amounts — standard
  美工 practice), NOT by loosening the clause.

## 2026-11-11 — run 3: R2 draw

- Verdict: **FAIL 27/30** — badge disc mean Δ36.5: the white glyph's
  antialiased boundary classifies red and poisons the mean. Fix: read
  the disc's red MEDIAN (the flat interior is the majority and is the
  design color), and an interim divisor bug (red sum ÷ whole disc)
  caught on the way.

## 2026-11-11 — run 4: R2 draw — **PASS 30/30**

- Self-inspection (image-by-image, vs the composite reference): the
  tickets read as tickets (notch + tear-dash legible at 100%); the
  vocabulary matches the real template's classic ticket family (tear
  line + notches + threshold band + 抢 corner badge); the row is
  balanced; ¥120 renders smaller than ¥20/¥50 (value auto-fit — the
  honest alternative was type crossing the tear line; the real-world
  practice is auto-fit, recorded here).
- Deliverable: runs/2026-11-11-draw/deliverable.png + verdict.json

## 2026-11-11 — run 5: R1 compose (the tutorial's real elements)

- Route: gen-strip.mjs compose → the three segmented airmail tickets
  (coupon-09/10/11) via importImage at native aspect, aligned row
- Verdict: **FAIL 4/7 → PASS 7/7** — the fingerprints first read Δ15.6
  with interior pixels PROVEN point-identical: an instrument window
  mismatch (the source scan covered the striped border frame; the render
  box excluded it). Same relative inset box on both sides → Δ≤8 honest.
- Self-inspection: real template elements on the declared row, clean
  edges, balanced; margins slightly asymmetric (right 8px vs left 12px —
  native-aspect widths, recorded, acceptable for the reuse rung).
- Deliverable: runs/2026-11-11-compose/deliverable.png + verdict.json

## The ladder 评级

- R1 compose: **PASS** (real tutorial elements, engine-placed)
- R2 draw: **PASS** (engine ops only; no tutorial pixels by
  construction — the generator draws every base itself)
- The 细节保留 rung of this task is R1 (real-pixel reuse); R2 is the
  无中生有 rung (every glyph/shape drawn from the declared spec).

## Findings 回灌

- ISSUES #3 (engine-finding): layer-effect shadow fills a notched
  silhouette's holes — flat notched modules stay unshadowed.
- ISSUES #4 (skill): importImage stages pixels; it is not a layer.
- Instrument-calibration lessons (hue wraparound, sampling-window
  parity, median-vs-mean under antialiasing) are recorded here — they
  were caught and fixed within this task's runs, the honest closure of
  a declared-spec instrument.
