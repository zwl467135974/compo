# T01 — 人像大字封面 (face-forward bold-title cover)

Task card #1 of [creator-covers](../README.md) — the direction's opener
and the CJK-typography stress test the occupation map calls for. Status:
**card + tooling landed 2026-11-14.**

The 人像大字型 archetype (ref-talkshow): a cut-out face-forward subject
over a treated field, a 2-line bold CJK title (line 1 smaller, line 2
much bigger), near-white glyph ink with a dark stroke/shadow rim for
separation, ONE highlight device (a solid banner strip behind the
leading phrase), an amber accent word. 1920×1080, everything critical
inside the 80px safe zone, the title surviving both the 3:2 APP re-crop
and thumbnail shrink.

The title rides the ENGINE's text layers (`text:` specs + `effects`
stroke/shadow) — NOT generator-drawn type assets: this direction exists
to exercise the CJK rasterizer (the map's flagged gating factor). The
subject cutout rides `setMask subject` (the u2net ML matte).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-portrait-woman.jpg` (1920×2880,
  pexels), archetype reference `materials/reference/ref-talkshow.jpg`
- **Deliverable 交付物:** `deliverable.jpg` — a 1920×1080 published-cover
  artifact + `cover-spec.json` (every declared geometry/threshold)

## Acceptance 验收 — `accept/cover.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1920×1080 |
| 2 | declared gradient field | probes (100,60)/(100,1020) inside ±14 of the declared stops |
| 3 | panels | panel centers lighter than adjacent field by ≥8 luma |
| 4 | cutout proof | the above-head window reads FIELD (mean luma ≤120), not the source's white wall — the matte actually cut |
| 5 | subject fingerprint ×2 | shirt + hair windows match the raw's mapped windows (Δ ≤18/channel; resample + JPEG compound budget) |
| 6 | title L1 ink | near-white ≥4% in the L1 window |
| 7 | L1 separation | the strip above L1 ≤110 luma (glyphs on dark field) |
| 8 | banner | banner-red ≥50% inside the banner window (glyph holes allowed) |
| 9 | title L2 ink | near-white ≥8% in the L2a window |
| 10 | stroke rim | dark-rim pixels ≥1.5% in the L2a window |
| 11 | accent word | amber ≥4% in the vs window |
| 12 | L2c ink | near-white ≥10% in the 现实 window |
| 13 | safe zone | NO near-white ink in any 80px margin band (subject full-bleed legal) |

Human clauses (the [quality bar](../README.md)): the title hierarchy
reads at thumbnail size (line 2 dominates), the highlight banner reads
as ONE device, the cutout carries no white-wall halo — compared against
the archetype reference, image by image.

## Runs 执行

`runs/` — dated dirs (deliverable + verdict + ladder), RECORDS.md
carries the iteration ladder and every attribution.
