# T02 — transparent-bg variant 透明底图

Task card #2 of [ecommerce-listing](../README.md) — per
[PROGRESS.md](../PROGRESS.md) this runs AFTER T01 closed, serially.
Status: **card + instrument landed 2026-10-31; ladder executed same day.**

天猫规则:每件商品至少一张白底图 + 一张透明底图。透明底图与 T01 同源——
同一抠图蒙版,交付形态从"压平到白底的 JPG"换成"带 alpha 的 PNG"。

## Task 任务

- **Input 输入:** same raw ladder as T01 (the matte pipeline is shared)
- **Deliverable 交付物:** `<material-stem>.png`, 800×800 PNG with alpha,
  background fully transparent
- **Per run 每次执行:** one material → one deliverable → one record

## Acceptance 验收 — `../accept/transparent.mjs`

| # | clause | value |
|---|---|---|
| 1 | format + size | PNG, exactly 800×800 |
| 2 | edge-touch 贴边 | alpha-content bbox touches L&R or T&B within 2px |
| 3 | occupancy 占比 | non-touched axis ≥ 50% (anti-speck; T01 run#5 lesson) |
| 4 | background transparency | outside bbox(+4px): alpha ≤ 2 |
| 5 | edge ring 边缘 | 4px band: alpha ≤ 8 |
| 6 | background removed | content must not touch all 4 edges |
| 7 | single component | disconnected part → fail; sets pass `--multi-ok` |

No bg-clue: transparency IS the background check — the color-identity
undecidability that needed exemptions in T01 (watch, display set) does not
exist here.

## Run flow 执行流

T01's driver with `TARGET=transparent` (same matte → fit → pass1 →
render-feedback cleanup (`--flatten` for the alpha proxy) → setMask →
final render), PNG output, this instrument. Human clauses identical to T01.

## Ladder results (2026-10-31) 战报

| material | verdict | note |
|---|---|---|
| headphones-yellow-bg | PASS | arc hole stays transparent (no flatten needed) |
| perfume-pink-bg | PASS | driver-native |
| sneaker-red-bg | PASS | knit perforations correctly transparent |
| sneaker-soft-bg | PASS* | instrument pass; props (peaches) retained — F6, carried from T01 |
| display-multi-object | PASS | --multi-ok product set |
| watch-gray-bg | SKIP (attributed) | matte fails at the source (T01 run#2, F3/F5) |
| sneaker-urban-bg | SKIP (attributed) | wrong-subject matte (T01 run#6a, F3) |

Score: 5 PASS / 2 attributed SKIP. The T01→T02 pair now satisfies the
天猫 white+transparent pair rule for every usable material.

## Attribution 归因

Same contract as T01: every failed clause gets software-defect or
skill-defect in the run record. No third excuse.
