# CALIBRATION — accept/white-bg.mjs 验收器校准记录

Calibrated 2026-10-31 against 6 synthetic fixtures (generated with
@napi-rs/canvas, not committed — regenerate from the recipes below).
Regenerate any time; verdicts must reproduce exactly.

2026-10-31 以 6 张合成夹具校准(生成配方如下,夹具本体不入库——随时可
再生成,判定必须逐位复现)。

| fixture | recipe | expected | actual |
|---|---|---|---|
| good-lr.jpg | white 800² + `#3c3c3c` rect (0,30,800,741) | pass | pass |
| good-tb.jpg | white 800² + `#3c3c3c` rect (118,0,565,800) | pass | pass |
| bad-pasted.jpg | headphones raw photo scaled to fill | fail (bg not removed) | fail ✓ |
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
   still must touch an axis and hold 70% occupancy. Product sets are not
   an excuse for a lazy layout.
3. Thresholds (248 bg / 240 ring / 245 content) are JPEG-honest. If a real
   run trips them wrongly → attribution event: tune here or fix software,
   and record which.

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
