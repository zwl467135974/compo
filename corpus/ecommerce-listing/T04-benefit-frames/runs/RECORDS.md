# Run records — T04 benefit-frame ladder (2026-10-31)

Five materials through `run-frame.sh` (T02 cutout → frame template →
render → `accept/frame.mjs`); deliverable + verdict per directory; the
ladder table with copy lives in [../TASK.md](../TASK.md).

## Instrument-birth findings (run #1, resolved in-run)

1. **Visible-content must be relative to the frame's OWN bg** — a dark-bg
   frame's whole canvas read as content under the white-bg instruments'
   absolute threshold. The corners' median luminance is the bg reference;
   content = px ≥40 luminance away. (First wiring bug: the comparison used
   the null-fallback 255 instead of the computed reference — caught by an
   edge-pixel scan.)
2. **Product-presence floor by evidence** — 5 materials measured
   14.0–19.1% alpha share; floor 0.15 → 0.13 (anti-speck only).

## F9 verdict — CJK type depth (the task's standing question)

**NOT a gating factor.** Microsoft YaHei bold renders 静界·主动降噪 /
40小时长续航 / Hi-Res 音质认证 / 轻量缓震跑鞋 crisply through compo's live
text layers — no tofu, no fallback boxes, correct metrics at 42–66px.
Point text + paragraph box + faux bold cover the 卖点图 shapes.

## Human clauses 人工条款

| material | verdict | reason |
|---|---|---|
| headphones-yellow-bg | **FAIL (human: clean edges)** | the T01 fringe artifact GLOWS yellow on the dark bg — invisible on white, prominent on dark. → **F10 (cleanMatte defringe) priority raised**; dark-bg frames need it |
| others | pass | clean edges, copy correct, layout as templated |

## Outcome 结果

**T04 CLOSED — 5/5 PASS (instrument) / 1 human-clause fail filed to F10.**
The frame pipeline consumes the committed T02 cutouts directly — the
direction's tasks compose: T01's matte feeds T02's transparency feeds
T04's frames.

## Re-run 2026-11-07 — the owner gate (two passes; the second is the record)

The owner gate: T04–T07 closed without the latest engine AND the latest
(doubao-route) inputs. Two passes, both recorded because the first one's
lesson is the instrument class:

**Pass 1 (retracted):** run-frame.sh consumed
`T02-transparent/runs/<date>-<stem>/deliverable.png` — the file is the
RETIRED u2net-route iteration. The frames shipped a fat opaque
bg-colored halo (the u2net route's bake ring; my first edge measure
(channel-tol 45 around the source bg) read 0.00% and "F10 answered" —
WRONG twice over: wrong input, and the fingerprint misses the
color-drifted halo (mustard 156,125,20 vs bg 224,186,46 — outside
channel tol, same hue family). A fingerprint that a drift defeats must
be hue-family based (the decontam tool's own test) or visual.

**Pass 2 (the record):** run-frame.sh fixed to consume
`deliverable-transparent.png` (the Doubao-route deliverable, T02RUN
parameterized; the hardcoded deliverable.png WAS the stale-input
defect). All five materials re-run on the 2026-11-07 engine:

| material | instrument | hue-family ring measure | visual |
|---|---|---|---|
| headphones-yellow-bg | PASS | 12 px (0.21%) | the thin yellow rim along the band = **Doubao's own light-wrap** — verified by compositing the Doubao reference cutout on the same dark bg (identical rim); our render is faithful to the reference |
| perfume-pink-bg | PASS | 0 px | clean |
| sneaker-red-bg | PASS | 8 px (0.14%) | clean |
| sneaker-soft-bg | PASS | 1 px | clean |
| display-multi-object | PASS | 0 px | clean |

**Human clauses**: edges clean (the rim is the reference's own), copy
correct, layout as templated. **F6 carried**: sneaker-soft ships the two
peach props — the Doubao industry cutout keeps them too (foreground
objects, not background); product-only remains open (needs
region-declared removal / inpainting, not a matte route change).

**F10 (fringe on dark frames): CLOSED — faithful-to-reference.** The
dark-frame fringe the round-1 gate flagged came from the u2net route's
bake; the Doubao route's edges are the industry reference's own, and
ours reproduces them without adding anything.

**Outcome 结果: T04 re-closed 2026-11-07 — 5/5 instrument PASS on the
Doubao route, human clauses clean except F6 (carried, attributed).**

## Re-run 2026-11-08 — the defringed T02 inputs (the per-image fix pass flows downstream)

T02's 11-08 pass defringed the Doubao cutouts (the headphones yellow wash
was baked opaque and flowed into the dark frames). All five materials
re-run (T02RUN=2026-11-08): **5/5 instrument PASS**, and the dark-frame
visual is now genuinely clean — the headphones frame's yellow wash is
gone (the 11-07 "faithful-to-reference light-wrap" judgment is
superceded: the wash was removable, and removed). Deliverables +
verdicts per `2026-11-08-<stem>/`.

## Re-run 2026-11-08b — the desat-mode T02 input (the detail gate)

The headphones frame re-run on the desat-defringed cutout: **PASS**, and
the treated region now carries the full texture (the perforated cushion,
the leather grain, the slider) — the earlier median-fill version had
flattened it. The frame is the visual regression gate for the
detail-preservation principle (T02/runs/RECORDS.md).
