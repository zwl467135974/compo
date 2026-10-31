# CALIBRATION — accept/white-bg.mjs 验收器校准记录

Calibrated 2026-10-31 against 6 synthetic fixtures (generated with
@napi-rs/canvas, not committed — regenerate from the recipes below).
Regenerate any time; verdicts must reproduce exactly. Re-calibrated after
each instrument change driven by real runs (attribution events).

2026-10-31 以 6 张合成夹具校准(生成配方如下,夹具本体不入库——随时可
再生成,判定必须逐位复现)。每次真实执行触发的仪器修订后复校。

| fixture | recipe | expected | actual |
|---|---|---|---|
| good-lr.jpg | white 800² + `#3c3c3c` rect (0,30,800,741) | pass | pass |
| good-tb.jpg | white 800² + `#3c3c3c` rect (118,0,565,800) | pass | pass |
| bad-pasted.jpg | headphones raw photo scaled to fill | fail (bg not removed) | fail ✓ (touch + bg-clue 80.8%) |
| bad-shadow.jpg | rect (0,60,800,681) + gray ellipse cy=770 disconnected below | fail (component) | fail ✓ |
| set-multi2.jpg | two rects touching L and R, union 800×601 | fail default / pass `--multi-ok` | fail ✓ / pass ✓ |
| set-multi.jpg (v1) | two rects NOT touching edges | fail | fail (touch+occupancy) — fixture lesson: a legit set must still obey edge-touch |

## Lessons baked into the instrument 已固化进验收器的教训

1. **A dark shadow reads as content, not background** (灰度 200 < 245
   content threshold) — it extends the bbox and every geometry clause
   passes. That is why clause 7 (connected components) exists: a cut+
   recomposed cast shadow is DISCONNECTED from the subject and gets caught.
   An ATTACHED shadow (no white gap) is undetectable by geometry — stays
   with the human clauses.
2. **`--multi-ok` relaxes only the component clause** — the union bbox
   still must touch an axis and hold the occupancy floor. Product sets are
   not an excuse for a lazy layout.
3. Thresholds are JPEG-honest, tuned by evidence: bg floor 248→245 (run #4:
   a single 246px of JPEG ringing); content 245; ring 240.
4. **Clause 3 occupancy = anti-speck floor (0.5), not 70%-both-dims** (run
   #5): the official spec fills the LONG axis for non-square products — the
   touched axis is clause 2's job. A wide shoe physically cannot reach 70%
   height.
5. **Clause 8 bg-clue excludes near-white (≥248) px** (run #5): a light bg
   (237,228,225) fingerprints the white canvas itself otherwise. And the
   clause is UNDECIDABLE when the product wears the bg's color family (run
   #2 watch band; run #6 cream products) — the designed answer is
   `--bg-max 1` + matte provenance + visual review, not a color test.

## Recipes 复现配方

```js
// node --input-type=module, cwd = repo root, out = $TEMP/wbg-fixtures
import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync } from "node:fs";
const mk = () => { const c = createCanvas(800,800); const x = c.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0,0,800,800); return [c,x]; };
{ const [c,x] = mk(); x.fillStyle="#3c3c3c"; x.fillRect(0,30,800,741);
  writeFileSync("good-lr.jpg", c.toBuffer("image/jpeg",92)); }
// … per the table above
```
