# T02 — 渠道变体批 (channel-variant set)

Task card #2 of [ops-visual](../README.md) — the T01 KV spawned into
the channel size matrix in one pipeline invocation: **公众号首图
900×383** (2.35:1) · **支付宝品牌 banner 1404×400** (3.51:1 ultra-wide)
· **H5 头图 750×360** (2.08:1). The craft: the KV's REGISTER (warm
hero, dark scrim, white title, green dates chip) survives every resize,
with per-channel re-composition (the hero cover-crops per ratio, the
copy block scales, the scrim direction follows the copy side).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-kv-coffee.jpg` + the T01 design
  system
- **Deliverable 交付物:** `variants/{wx900,alipay1404,h5_750}/deliverable.jpg`
  + per-variant spec + a parsed batch verdict

## Acceptance 验收 — `accept/set.mjs <variants-root>`

Per variant (declared in its spec):

| # | clause | value |
|---|---|---|
| 1 | dims | exact per channel |
| 2 | hero fingerprint | the hero-zone window vs the raw's mapped crop, mean Δ≤10 |
| 3 | copy-zone register | the scrim darkens the copy side (copy-zone mean ≤ hero-zone mean − 15) |
| 4 | title ink | white ≥6% in the title window |
| 5 | chip | green ≥40% + white label ≥5% |
| 6 | safe zone | ink extents ≥ the declared margins (geometry) |

BATCH verdict parsed. Human clauses: three sizes read as ONE campaign
(the same register, the same hierarchy); each fits its channel without
stretch or dead space.

## Runs 执行

`runs/` — dated dirs (per-variant deliverables + verdicts + batch),
RECORDS.md carries the ladder.
