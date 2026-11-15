# RECORDS — T03 双人批量 执行记录

## 2026-11-15 — runs 1-3: the batch built; two honest instrument
## re-declarations

- run 1 FAIL 3/6: the woman's BOTTOM corners read her shoulder/shirt —
  [instrument] shoulder-up portraits have the SUBJECT reaching the
  bottom edge by design: the bottom corners are subject, not bg. The
  bg verification moved to the top corners + the mid-side probes at
  0.35H.
- run 2 FAIL 3/6: her WAVY HAIR reaches the right frame edge below
  0.2H — the right-side probe at 0.35H read hair (luma 68). The
  placement is DECLARED GEOMETRY (like the crop): per-subject bgProbes
  declared in the gen, carried in the spec, placed where the bg
  genuinely shows (her right probe at 0.16H).
- process: two of the three fixes landed via unasserted patches again
  (the helper's x-honoring and the spec's bgProbes carry) — the
  grep-after-patch discipline is now written into this RECORDS as the
  third reminder.

## 2026-11-15 — final: **PASS 6/6 + BATCH PASS + human gate PASS**

- The six-photo strip: both subjects × three bg colors, the head
  proportion standard held per photo, the hair edges clean on blue/red
  for both bg-luminance regimes (the man's dark-on-dark, the woman's
  white-on-white with the wavy hair), the registers consistent. **Human
  gate PASS.**

## The ladder 评级

- Batch: **PASS** — two subjects × three bg colors in one pipeline
  invocation, per-photo declared specs (crop geometry + probe placement
  per subject), a parsed batch verdict.

## Lessons (standing practice)

- The probe/window DECLARATION is per-subject geometry: heads and hair
  sit at different positions — the declared placement carries the
  measured reality, and the instrument reads the declaration.
- The bg-verification placement respects the subject's silhouette
  extent (hair to the frame edge, bodies past the bottom edge) — the
  corners are NOT universally bg.
