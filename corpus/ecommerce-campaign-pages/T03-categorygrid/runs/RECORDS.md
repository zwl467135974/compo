# RECORDS — T03 category grid (金刚区) 执行记录

## 2026-11-11 — materials day 素材日 (autonomous round)

- Dedicated 金刚区 PSD sets are login/payment-gated everywhere tried
  (17sucai, 包图网, 千图网, 我图网, 启学员) — recorded in
  MATERIALS.md as the 最好-clause partially met. A chinaz 双十一
  landing-page PSD was downloaded as a candidate and DISCARDED (no
  entrance grid — wrong module).
- REAL materials landed instead: the designer showcase sheet
  (素材UI梦, 1242×1242, Ps/Ai/Png families) → ONE consistent
  letter-badge circle family segmented into 10 alpha tiles
  (icon + baked CJK label; probed layout: rows y596/744, pitch 109px,
  white-field flood keying) + the REAL JD app home screenshot as the
  structural reference. Both registered with source URLs + SHA256SUMS.

## 2026-11-11 — run 1: R1 compose (first render)

- Route: gen-grid.mjs compose → apply → render → accept/grid.mjs
- Verdict: **FAIL 9/10** — element fingerprints Δ41–89 with everything
  else green. Probed (not guessed): the source opaque-only mean reads
  the saturated icon colors; the flat render's window shows the WHITE
  card through the transparent pixels. The honest model = source
  composited over the declared tile fill — and it matched the render
  to Δ≤0.4/channel BEFORE the clause changed (181.6,224.5,245.9 vs
  181.2,224.4,245.9): the placement was already pixel-faithful, the
  instrument's model was wrong, not the render.
- Deliverable: runs/2026-11-11-compose/ (the fixed instrument's PASS
  render archived; the failed run-1 verdict lived only in $TEMP and is
  superseded — the fix changed the INSTRUMENT's model, not the design).

## 2026-11-11 — run 2: R1 compose — **PASS 10/10**

- Self-inspection: the grid reads as a real 金刚区 — one consistent
  family, even rhythm, clean icons on white (no keying halos), the red
  进店 pills carry the campaign accent; labels are the tiles' own
  baked CJK (购物/美食/饮品/水果/简餐/外卖/签到/药店).

## 2026-11-11 — run 3: R2 draw (无中生有 rung)

- Route: gen-grid.mjs draw — geometric icon marks (bolt/crown/gift/
  tag/box/calendar/gem/play, code-drawn per the settled creation rule)
  + engine titles (限时秒杀/大牌钜惠/新人专享/直降专区/免费领取/
  签到有礼/会员日/直播间) + the pills.
- Honesty fix BEFORE closure: the run first printed 10/10 with the
  element clauses passing VACUOUSLY (no real elements on this rung) —
  the instrument now carries the R2 vocabulary's own real thresholds
  (mark disc chromatic MEDIAN == declared color, white glyph ink ≥4%).
- Verdict: **PASS 10/10** after one image-by-image catch: the 签到
  calendar's check was white-on-white (invisible) — fixed to the disc
  color and re-rendered (the owner-gate clause working; recorded, not
  papered over).
- Deliverable: runs/2026-11-11-draw/deliverable.png + verdict.json

## The ladder 评级

- R1 compose: **PASS** (real designer tiles, engine-placed — the
  template-reuse job; 细节保留 level: real pixels reused intact)
- R2 draw: **PASS** (code-drawn marks + engine type — the 无中生有
  rung at the code-drawn level; no tutorial pixels by construction)

## Instrument lessons (recorded, fixed in-round)

- Fingerprint model: transparent source px must be modeled as the
  UNDERLAY they reveal in a flat render (tile fill), never skipped —
  skipping compares saturated colors against a white-backed composite.
- Vacuous clauses: a rung without a feature must run that feature's
  OWN vocabulary's clauses, not inherit N/A greens silently.
- Mark reads use the median (antialiased glyph boundaries poison
  means — the T02 badge lesson, now standing practice).
