# RECORDS — T05 A/B 标题变体批 执行记录

## 2026-11-14 — runs 1-3: plumbing + instrument calibration

- run 1 died silently: the generator's spec OMITTED `segments` (the
  instrument crashed; `set -e` exited the runner before any report).
  Fixed (spec carries segments) + the runner now reports
  INSTRUMENT CRASHED explicitly instead of dying quiet.
- run 2 FAIL 0/4, all real calibration:
  - **fingerprints ΔNaN** — [instrument] the mapped sample read the
    SCALED raw canvas (678×1017) with RAW coords (2180 > 1017 → out of
    bounds). The mapping is FINAL px → scaled canvas at (fx−S.x, fy−S.y).
  - **accent ≥50%** — a units slip (0.5 written for "0.5%"); the
    declared accentMin is a fraction: 0.005.
  - **B's gray segment counted zero ink** — the >205 threshold missed
    the intentional [198..215] gray; brightened to [215,215,222] (a
    declared design value, not a loosened threshold) + the ink clause
    now counts two-tone titles (white OR accent — C's amber tail is
    title ink by design).
  - **C's L2 6.4%** — same two-tone cause, fixed by the clause above.
- run 3 FAIL 3/4: B's banner red 34.2% — **the banner ran UNDER the
  subject** (box ended x 1225 > subject 1050; the hair covered its
  right end). The real finding: 「月薪3千 vs 月薪3万」 is 10 glyphs —
  at 130px it CANNOT fit the left zone. The craft answer: the long
  contrast pair runs SMALLER (95px), the whole line re-composed inside
  the safe area clear of the subject.

## 2026-11-14 — run 4: **PASS 4/4, BATCH PASS (parsed)**

- Image inspection: four DISTINCT click-hooks over one frame — A the
  established 理想职业vs现实 control; B the gray→white contrast pair
  with the banner now clear of the subject; C the long-quote with the
  amber tail + underline; D the 深度 badge + plain white question line.
  Hierarchy and device placement professional in each. **Human gate
  PASS.**

## The ladder 评级

- Batch: **PASS** — one design frame, four declared title systems, one
  pipeline invocation, per-variant verdicts + a parsed batch verdict.

## Lessons (standing practice)

- The instrument's mapped sampling must state WHICH canvas it samples
  (scaled vs raw) — the NaN was a canvas mix-up, not a placement error.
- Long CJK lines have a hard budget: glyph count × size ≤ the text
  zone's width. Declare the size from the budget, not the other way.
- A crashed instrument under `set -e` dies silently — runners must
  catch and PRINT the crash (the INSTRUMENT CRASHED branch).
