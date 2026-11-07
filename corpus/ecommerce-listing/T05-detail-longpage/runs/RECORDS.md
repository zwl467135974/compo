# Run records — T05 detail long-page ladder (2026-10-31)

Five materials through `run-longpage.sh` (790×2000, four modules):
deliverable + verdict per directory; ladder in [../TASK.md](../TASK.md)
— all PASS.

## Instrument-birth findings (run #1, resolved in-run)

1. **Margins are per-module** — the dark spec/info bands are DESIGN, not
   stray content; a whole-page margin scan against the hero bg fails every
   dark module. Each module measures against its own declared band color.
2. **Agent-side text rasterization must wrap** — the live text spec wraps
   greedily at boxW in the editor; the generator's fillText does not, and
   an unwrapped long line's ink reached the canvas edge. The generator now
   measure-wraps identically.

## The sidecar-spec pattern (the task's crystallized contribution)

The generator DECLARES the full design into `longpage-spec.json` (module
bands with colors, text regions) and the instrument verifies the RENDER
against the declaration — bands by sampled color (≤6/channel), text by
slot ink spread. Design-as-declaration closes the "instrument can't know
the intent" gap that forced human clauses in T04.

## Outcome 结果

**T05 CLOSED — 5/5 PASS.**

## Re-run 2026-11-07 — the latest engine + the Doubao inputs (the owner gate)

All five materials re-run through `run-longpage.sh` (T02RUN parameterized;
the driver now consumes `deliverable-transparent.png` — the Doubao-route
deliverable; the hardcoded `deliverable.png` was the stale u2net
iteration, the same defect T04's driver had). **5/5 instrument PASS** on
the 2026-11-07 engine (module bands, margins, text ink, hero presence,
clipping all hold). Deliverable + verdict per `2026-11-07-<stem>/`.
The long pages inherit the Doubao edges — the same faithful-to-reference
rim T04 verified; F6's peaches appear in sneaker-soft's detail close-up
(carried, attributed).

## Re-run 2026-11-08 — the defringed T02 inputs

All five materials (T02RUN=2026-11-08): **5/5 instrument PASS** on the
defringed cutouts. Deliverables + verdicts per `2026-11-08-<stem>/`.
