# RECORDS — T01 三步教程版式 执行记录

## 2026-11-15 — the build + run: **PASS 19/19 + human gate PASS**

- The dogfooding deliverable: the product-retouch pipeline's three
  stages (raw capture → matte cutout → light rebuild) as a tutorial
  plate — cover-fitted rounded panels, numbered badge chips (drawn
  circles with white numerals), stage names, bilingual caption bands,
  the plate header.
- One calibration: the badge numeral band declared ≥3% WITH its
  mechanism (the digit ink varies by glyph — "1" reads 3.6% where
  "2"/"3" read 5%; a missing digit reads ~0.5% — the real separation is
  present-vs-absent).
- run 1 crashed on the captions' undeclared windows (the gen's spec
  omitted the window/grayMin fields the instrument reads — the
  declaration discipline: every field the instrument reads is declared
  in the gen).

## The ladder 评级

- Plate: **PASS** — the engine rendering its own documentation plate:
  three cover-fitted panels + drawn badges + engine text layers, all
  bands at their declared thresholds.

## Lessons (standing practice)

- The gen/instrument contract is a FIELD contract: every field the
  instrument destructures must be declared in the gen's spec — an
  omitted field crashes the instrument (crash at the destructure, not
  at the gen).
- A digit-ink band carries the glyph-variance mechanism ("1" ≠ "2" ≠
  "3" in ink share).
