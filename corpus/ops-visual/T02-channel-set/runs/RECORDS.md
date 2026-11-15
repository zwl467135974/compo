# RECORDS — T02 渠道变体批 执行记录

## 2026-11-15 — runs 1-3: the build, two instrument bugs, one craft fix

- run 1: the instrument crashed on a missing second arg (the runner's
  invocation), then the recalibration surfaced three real finds.
- **the fingerprint stride bug** — [instrument] the raw sample index used
  the WINDOW width as the stride (`yy * ww + xx`) while `rd` was the
  FULL raw data (1600-wide stride): structured garbage Δ94-104. The
  stride is the RAW's width: `ri = (sy * raw.width + sx) * 4`.
- **the copy-zone clause compared the wrong reference** — copy-band vs
  the HERO side's mean: this image's hero side (x 0.82W) is the dark
  shirt, while the copy side sits on the bright pour — the copy read
  BRIGHTER than the "reference" by construction. Re-declared to the
  LOCAL baseline (the T01-white-bg lesson generalized): the copy band
  vs ITS OWN raw-mapped band, −15.

## 2026-11-15 — run 3: PASS 3/3 — and the human gate caught the wrapped
## dates label

- 「3.15 — 4.15」 wrapped in the wx900/h5 chips ("15" dropped below) —
  the white-ink clause passed (presence ≠ integrity, the T05 lesson
  repeated). Fixed: the chips widened (230/260/200) + the label sizes
  rescaled per channel; wx900's diluted label share got its own declared
  band (0.03 — a complete label reads 4.9%, a missing one ~0.1%).

## 2026-11-15 — final: **PASS 3/3, BATCH PASS + human gate PASS**

- Three channels read as ONE campaign: the same register (warm hero,
  dark scrim, white title, green chip), each composed for its ratio —
  no stretch, no dead space, the dates label single-line everywhere.

## The ladder 评级

- Channel set: **PASS** — the KV register parametrized across three
  channel ratios, per-channel declared specs + shared clause code +
  parsed batch verdict.

## Lessons (standing practice)

- Mapped-sample strides are the RAW's width, not the window's (the
  stride bug's signature: structured garbage Δ~100).
- A presence clause (ink share) proves presence, not integrity — the
  wrapped-label catch is now a THREE-TIME lesson (T05, T02-ops ×2).
- The scrim/register comparison uses the LOCAL raw-mapped baseline —
  cross-zone comparisons break on asymmetric photos.
