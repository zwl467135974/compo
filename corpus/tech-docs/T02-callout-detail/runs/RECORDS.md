# RECORDS — T02 标注特写图 执行记录

## 2026-11-15 — the build: two structure finds, then PASS

- **the gen rendered the deliverable as a FILE while the runner applied
  ops to a BLANK project** — the chips/leader lines drew into a
  canvas whose deliverable.jpg got overwritten by the engine's render of
  an empty manifest (only the caption ops existed). The structure fix:
  the drawn base (detail + chips + lines) becomes `images/base.png` as
  the bg LAYER, the captions ride the engine text layers — the ops then
  carry everything.
- **the instrument's raw path pointed at the archived run dir** (which
  doesn't archive images/) — the fingerprint's ENOENT. The raw reads
  from materials/ (the registered source), the same contract T02-sets
  used.
- run 2: **PASS 17/17 + human gate PASS** — the leader lines land ON
  the features (crown/bracelet/dial), the chips readable, the captions
  bilingual, no chip covering its feature.

## The ladder 评级

- 标注特写图: **PASS** — the detail crop + three callouts (chips +
  leader lines + captions), the base as a declared layer, the captions
  as engine text layers.

## Lessons (standing practice)

- A gen that draws pixels AND emits ops must put the drawn pixels INTO
  the ops (as a layer asset) — writing a deliverable.jpg alongside ops
  invites the render to overwrite it with an empty manifest.
- The instrument reads materials from the registered source path, not
  the archived run dir (the run dir archives deliverables + verdicts).
