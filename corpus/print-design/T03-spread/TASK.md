# T03 — 画册跨页 (the brochure spread)

The direction's LAST card — the booklet spread at print discipline:
an A5 landscape spread (two 148×210 mm pages), the exhibition photo
band crossing the gutter FULL-BLEED (past the head trim), the CJK
heading and body columns inside the declared margins (the gutter
inset respected), the folios 「12」「13」 and the footer rules, and the
whole type field locked to a declared 25px baseline grid. The
booklet-spread photo is the craft target; the direction's acrylic
pack supplies the band artwork.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the direction's registered acrylic pack
  (`materials/raw/`) + the booklet-spread reference
  (`materials/reference/booklet-spread-ref.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — the bleed canvas
  1784×1276 (the spread 1748×1240 + 18px bleed) + `spread-spec.json`

## Design 设计 (declared)

- Pages 874×1240 px each (148×210 mm @150dpi); the gutter at canvas
  x=892; margins: head/foot/outer 89px, gutter inset 71px.
- The crossing band: the inverted-teal acrylic (mercury-rising,
  declared invert recipe, source band [0,900,2259,757]) spanning the
  FULL canvas width (bleeding past both trims and the head), canvas
  y [0..620] — the photo crosses the gutter continuously.
- Left page: the heading 「夏日声响」 (size 60 bold) + the sub-line
  「2016 户外音乐节 · 展览画册」 (size 24) + two CJK paragraphs
  (size 20). Right page: two CJK text columns (size 18).
- Folios 「12」「13」 (size 24) at the foot outer corners + a footer
  rule per page (1px white→no: dark 1px rules on white).
- The baseline grid: pitch 25px, origin y=700 — every text block's
  declared y sits on the grid.

## Acceptance 验收 — `accept/spread.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1784×1276 |
| 2 | crossing band | non-white ≥95% along a full-width sample row inside the band (the gutter crossed continuously) |
| 3 | band fingerprints | two windows (left/right of the gutter) vs mercury-rising THROUGH the declared invert + source band, box-averaged, \|Δluma\| mean ≤12 |
| 4 | gutter inset | the text columns' boxes respect the 71px gutter inset (geometry) |
| 5 | heading ink | ≥5% dark ink in the heading window |
| 6 | body ink | ≥3% per column window (4 windows) |
| 7 | folios ink | ≥2% dark per folio window |
| 8 | baseline grid | every declared text y ≡ origin (mod 25) |

Human clauses: the spread reads as a printed CATALOG spread at a
glance — the photo crossing the fold confidently, the type field
calm and gridded, the folios placed like a real book; the
booklet-spread reference judged side by side.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
