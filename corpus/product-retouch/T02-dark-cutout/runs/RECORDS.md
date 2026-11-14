# RECORDS — T02 暗底抠图 执行记录

## 2026-11-14 — run 1-2: the instrument built and calibrated

- plumbing: createCanvas import missing; three `get()` call-sites missing
  the first argument (the classic silent-optional-arg crash — the error
  line points INTO get, not at the caller).
- recalibration revealed the real finds:

## 2026-11-14 — THE MEASURED FINDS

1. **DARK-ON-DARK mirrors white-on-white (ISSUES #15's twin)** — the
   fine bracelet links and the strap corner are DARK metal on DARK wood:
   the matte at t0.35 ate them, and t0.22 recovered nothing measurable
   (bracelet Δ28 across both thresholds; the strap-corner extent probe
   read field). The B8 family now spans BOTH polarities: the ML matte
   fails at LOW-CONTRAST boundaries in either direction.
2. **The camera-raw-style response, matte edition**: contrast/threshold
   shopping doesn't recover a boundary the model never saw — dark-on-dark
   needs edge-aware refinement (B8), not threshold sweeps.
3. **Point probes fail on textured subjects** — three probe placements
   landed on the bracelet's shadowed links (luma 14-24 < field): a point
   statistic on a textured subject is placement roulette. The robust
   instrument: the METAL-PIXEL AREA statistic (the composite's bright-metal
   count within the watch extent — measured 31,637 at t0.22; eaten
   links/corners collapse it). Placed off the MEASURED metal distribution
   (scratch/find-metal.mjs — scan the composite, derive the zones).

## 2026-11-14 — final: **PASS 9/9 + human gate PASS**

- The deliverable: the watch fully intact on the new dark field — dial,
  hands, subdials, both bracelet sections, the crown; edges clean, NO
  wood fringe (0 px in the 12px band), the link gaps showing the field
  naturally (holes are holes — the dial-solidity clause that tried to
  flag them was deleted: a field-color match cannot distinguish a dark
  dial from a dark field; the fingerprint clause is the integrity
  measure). **Human gate PASS.**

## The ladder 评级

- Cutout: **PASS** — the ML matte (t0.22) + dark hero field; the
  instrument: mapped mean-fingerprints + metal-area structure + a
  wood-fringe detector (R−B signature of the OLD bg — reusable for any
  bg-swap halo check).

## Lessons (standing practice)

- Instrument zones/probes avoid: silhouette boundaries, high-frequency
  content for max statistics, dark-on-dark color matches. Mean statistics
  and area statistics are placement-robust.
- A composite-bg-swap instrument can detect the OLD bg by its COLOR
  SIGNATURE (wood R−B) — the halo detector for any bg swap.
- The dark-on-dark matte limit joins the near-white-on-white limit
  (ISSUES #15): the B8 family covers low-contrast boundaries in both
  polarities.
