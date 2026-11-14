# RECORDS — T02 batch 批量同配方 执行记录

## 2026-11-14 — materials 素材扩充

- Two more REAL photographs registered: raw-lake-mountains.jpg (700×1244,
  红动中国, calm-bright turquoise lake) and raw-sunset-stream.jpg
  (1500×2000, 东方摄影, low-key warm sunset stream) — the batch is N=4.
  A 4096px cityscape was skipped (source 灵感渲染 = AI renders, not
  photographs — the real-photo discipline held).

## 2026-11-14 — the batch driver's shakedown

- Run 1-2 failures were the DRIVER's own path bugs (a double-cd made the
  instrument read photo-x/photo-x/develop-spec.json; the original-photo
  arg resolved relative to the batch dir) — plumbing, not clauses.

## 2026-11-14 — the tier-order bug (the round's REAL find)

- The clean generator rewrite exposed a TIER-ORDER bug in the recipe
  chain: BIMODAL checked BEFORE LOW, so the sunset-stream (meanLum ~66,
  dark foreground + warm bright sky = BOTH low and bimodal) was labeled
  "low" but RECEIVED the bimodal recipe (exposure 0 + blue-band mixer on
  a photo that needed +1.05 EV). Tier order fixed: HIGH → LOW → BIMODAL
  → BRIGHT_CALM → flat (a photo's KEY is its dominant tonal condition;
  bimodal-protect only applies to mid-luma photos).

## 2026-11-14 — final: **BATCH 4/4 PASS**

| photo | key | verdict |
|---|---|---|
| sky-clouds | bimodal | 9/9 (exposure 0 + blue-band mixer) |
| portrait-window | low | 9/9 (exposure +1.05 lift) |
| lake-mountains | bright-calm | 9/9 (verify-NO-HARM polish) |
| sunset-stream | low | 9/9 (low-key warm lift) |

- Image inspection (all four): each developed photo reads naturally and
  better than its flat raw — the recipe generality claim holds ACROSS
  four tonal characters with zero per-photo hand-tuning beyond the
  declared tier rules.

## The ladder 评级

- Batch: **PASS** — one pipeline invocation, four photos, per-photo
  verdicts archived, the tier table (high/low/bimodal/bright-calm) now
  covers the four tonal characters the material library presents.

## Lessons (fixed in-round, standing practice)

- TIER ORDER is part of the recipe: a photo can qualify for two tiers
  (low AND bimodal) — the check order encodes the priority (dominant
  tonal condition first).
- The batch driver's own plumbing (project dirs, arg paths) needs the
  same probe-first discipline as the instruments.
