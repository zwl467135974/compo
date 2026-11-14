# RECORDS — T02 A/B variants batch 执行记录

## 2026-11-14 — the batch grammar 批量语法 (autonomous round)

- The T01 generator generalized: `--config <json>` overrides the slot
  copy (product/price/ribbon/badge/gift) and the theme palette
  (frame/field/badge). No layout change is possible by config — the
  theme swaps colors and words, the anatomy stays pinned (the T06
  discipline carried into the module).
- Four configs landed in `configs/`: 618-violet (headphones ¥369.9),
  nianhuo-crimson (perfume ¥459), shuang11-blue (watch ¥1299),
  618-gold (soft sneaker ¥399) — four themes × four products × four
  conversion messages.

## 2026-11-14 — runs 1-2: the batch driver's own shakedown

- Run 1: all four configs applied into ONE project root — every
  sub-dir's verdict read a missing ad-spec.json. Rewritten: one project
  per variant, each carrying its own spec.
- Run 2: the per-variant PASSLINE extraction read the empty line above
  the VERDICT line (batch FAILed on parsing, not pixels). Fixed to grep
  the VERDICT line.

## 2026-11-14 — run 3: **BATCH PASS** (4 × 14/14 + distinctness 1/1)

- Pairwise distinctness: all 6 pairs differ ≥15/channel at the
  conversion windows (themes AND copy AND products all differ).
- The IMAGE GATE then caught a REAL config-flow defect the instrument
  cannot see: v2/v3/v4's gift chips still read 素材本/错题本 while their
  configs declared 香薰小样×2 / 表带×1 / 运动袜×3双 — the gift label was
  gated on the boolean `variant` flag, not on the config (the label now
  follows the config; re-rendered, re-verified, re-inspected: v2 reads
  赠 香薰小样×2 ✓).
- Verdicts archived per variant; distinct.json alongside.

## The ladder 评级

- The batch: **PASS** — the direction's speed claim made executable:
  four distinct conversion messages from one layout, one pipeline, one
  instrument (registered real cutouts — 细节保留 intact).

## Lessons (fixed in-round, standing practice)

- Badge hue bands derive from the DECLARED fill (themed badges are
  violet/blue/gold — the hard-coded red family would fail them all; the
  T04 lesson, now in the shared T01 instrument).
- Per-variant projects carry their own spec (the instrument's project
  argument is per-variant, not per-batch).
- Config-flow is image-gate territory: an instrument can't check copy
  it doesn't declare — the 逐图人审 caught what the clauses couldn't.
