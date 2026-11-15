# RECORDS — T03 画册跨页 执行记录

## 2026-11-15 — run 1: **PASS 16/16**（首跑即绿，仪器自身两处写法 bug 修后）

- The direction's LAST deliverable: the A5 landscape spread (two
  148×210 mm pages, bleed canvas 1784×1276) — the inverted-teal
  acrylic band (mercury-rising source band [0,900,2259,757] through
  the declared invert) crossing the gutter FULL-BLEED past the head
  trim, the CJK heading 「夏日声响」 + sub-line + two paragraphs on
  the left page, two CJK columns on the right (one narrating the
  spread's own construction), the folios 「12」「13」 at the foot outer
  corners with footer rules, and every text block locked to the
  declared 25px baseline grid (origin y=700).
- The instrument clauses: the crossing verified by full-width row
  samples (non-white ≥95% at three depths — the gutter crossed
  continuously), the band fingerprinted in two windows STRADDLING
  the gutter (box-averaged through the declared invert + source
  band, |Δluma| ≤12), the gutter inset as geometry, the CJK ink
  clauses, the folio ink, and the baseline-grid clause (every
  declared y ≡ origin mod 25).
- Two instrument-side bugs fixed before the first verdict (both
  write-time slips, caught by --check/crash, not threshold issues):
  the folio ops line's paren typo, and clause 6's outer destructure
  iterating `.entries()` of a pair-array (crashed on a string). The
  gen's first run also carried the T01-class arrow-IIFE typo. No
  engine findings.
- Self-inspection (the unattended gate, at the human clause's
  rigor): the spread reads as a printed CATALOG spread — the photo
  crosses the fold confidently, the type field calm and gridded,
  the folios placed like a real book; the booklet-spread mockup
  reference judged side by side. Honest deltas: the band's cyan is
  brighter than the reference's inner-page palette (the invert
  recipe's register — coherent with the direction's T01/T02), and
  the right column wraps at 330px boxes (declared). OWNER REVIEW
  WELCOME — the gate judgment is the run's own.

## The ladder 评级

- 画册跨页：**PASS** — the spread grammar (gutter crossing, folios,
  baseline grid, margin insets) declared and instrumented.

## Lessons (standing practice)

- **The crossing clause IS the gutter clause**: full-width row
  samples at several depths verify the crossing continuously — no
  per-side fingerprint needed to prove "crosses".
- **Grid discipline is a declaration**: the pitch/origin live in the
  spec; the instrument checks the declared y's against it (geometry,
  free).
- Destructuring `.entries()` of pair-arrays double-shifts — write
  `for (const [a, b] of pairs)` directly.
