# T05 — A/B 标题变体批 (A/B title-variant batch)

Task card #5 of [creator-covers](../README.md) — the occupation map's
"high-variant iteration at speed": ONE design frame (the T01 talkshow
cover: cutout subject + gradient field + panels), FOUR declared title
systems batched in one pipeline invocation, per-variant verdicts + a
parsed batch verdict. The A/B discipline: the constant line
「你小时候的梦想」 stays fixed; the VARIABLE is the L2 title + accent
device — one variable per variant:

- **A**: 理想职业 vs 现实 — red banner behind the lead phrase (the
  established design; the control)
- **B**: 月薪3千 vs 月薪3万 — gray-to-white contrast pair + banner
  behind the payoff
- **C**: 第一份工作教会我的事 — long-quote variant (size 90), amber
  tail + amber underline bar, no banner
- **D**: 裸辞之后我后悔了吗 — green 深度 badge above + plain white line

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-portrait-woman.jpg` (the T01
  subject; variants iterate the design, not the material)
- **Deliverable 交付物:** `variants/{a,b,c,d}/deliverable.jpg` + per-
  variant spec + a PARSED batch verdict

## Acceptance 验收 — `accept/ab.mjs <variants-root>`

Per variant (declared in its spec):

| # | clause | value |
|---|---|---|
| 1 | dims | 1920×1080 |
| 2 | subject fingerprint | shirt window vs the raw's mapped window Δ≤18 + the above-head cutout proof ≤120 |
| 3 | constant line ink | 你小时候的梦想 near-white ≥4% |
| 4 | L2 ink | ≥10% in the declared L2 band |
| 5 | accent presence | the variant's declared accent color ≥1.2% in the band |
| 6 | device | banner/underline/badge: declared color share ≥40-45% (+ label ink for badges) |
| 7 | safe zone | declared boxes ≥80px inside (geometry) |

BATCH verdict: parsed from the JSON's top-level pass (never grepped —
the lesson bitten twice).

Human clauses: the four variants read as FOUR distinct click-hooks over
the same frame (the A/B point); hierarchy and device placement stay
professional in each.

## Runs 执行

`runs/` — dated dirs (per-variant deliverables + verdicts + batch),
RECORDS.md carries the ladder.
