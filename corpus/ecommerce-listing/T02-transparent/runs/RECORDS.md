# Run records — T02 transparent ladder (2026-10-31)

All five usable materials through the shared driver (`TARGET=transparent`):
scaffold → u2net cut → fit → pass1 → render-feedback cleanup (`--flatten`
alpha proxy) → setMask → final PNG render → `accept/transparent.mjs`.
Deliverable + verdict per directory; the ladder attribution table lives
here (all PASS rows carry no defect).

## Ladder 战报

| material | verdict | attribution |
|---|---|---|
| headphones-yellow-bg | PASS | run 1 flagged components:2 — the transparent instrument is MORE honest than the white one: closing re-added mask over hole slivers = floating debris, invisible on white, garbage on alpha. Fixed in-task via `--keep-largest` (largest mask component only); re-run PASS parts 1 |
| perfume-pink-bg | PASS | driver-native |
| sneaker-red-bg | PASS | knit perforations correctly transparent |
| sneaker-soft-bg | PASS | cleanup auto-skipped (light bg ≈ white proxy → residual 435k guard); raw matte already clean |
| display-multi-object | PASS | --multi-ok product set; one connected composition |
| watch-gray-bg | SKIP (attributed) | source matte fails (T01 run#2 — F3/F5/F7) |
| sneaker-urban-bg | SKIP (attributed) | wrong-subject matte (T01 run#6a — F3) |

## Findings 学到的东西

1. **The transparent instrument sees what the white one cannot.** Alpha
   content exposes floating debris and edge artifacts that flatten to
   invisibility on white. Clause-for-clause identical geometry, strictly
   stronger honesty.
2. **`--keep-largest` added to the cleanup tool** — disconnected mask
   fragments are debris by definition for single-product listings; NOT
   unconditional in the driver (legit non-touching product sets would be
   deleted) — pass via `CLEANUP_EXTRA` when the task is single-product.
3. **Polish item filed (F10):** the mask-edge fringe shows warm on
   transparent deliverables (semi-transparent edge blend) — `cleanMatte`
   (defringe) is the op-level remedy; queued, not fixed mid-task per the
   working rules.

## Outcome 结果

**T02 CLOSED — 5 PASS / 2 attributed SKIP.** The 天猫 white+transparent
pair rule is now satisfied for every usable material by the T01+T02 pair.

## Re-check 2026-11-07 — the u2net route on the latest engine (NOT a refresh)

The 2026-11-07 re-run first went out mislabeled as "the upstream refresh" —
CORRECTED after the owner's gate: **the latest T02 deliverables are the
Doubao-route files already on disk** (deliverable-transparent.png in the
2026-10-31 dirs, per round 2's adoption, commit 008261f). This re-run
exercised the RETIRED u2net route (run-material.sh) on the 2026-11-07
engine, and the result re-confirms round 2's verdict, worse:

| material | u2net re-check | note |
|---|---|---|
| all 5 | instrument PASS, visually INFERIOR | headphones carries an OPAQUE bg-colored bake ring (~74k px, 7.8% of the raw canvas; decontam bakes alpha=clean-mask luma, and cleanMatte by design cannot reach alpha>200 px) — worse than the 10-31 u2net deliverable.png and far worse than the Doubao reference |

Verdict: the u2net route stays RETIRED for the halo-class materials
(round-2 verdict unchanged); the Doubao route remains the accepted
pipeline. The opaque-bake mechanism is recorded as a fix-queue
observation (only relevant if the u2net route is ever revived:
decontam's bake must clamp alpha to the REFINED mask's soft band, and
cleanMatte's defringe should reach it). watch/urban remain attributed
skips (F3/F5/F7) — the Doubao cutouts for them exist in
materials/reference/doubao/ and are available to any task that wants
the wider ladder.

## Fix pass 2026-11-08 — the owner gate: every image inspected, every defect fixed one by one

The owner gate on the 11-07 state: the u2net re-check dirs were garbage
(the erase ate the white shoes — the F13 class) and were REMOVED; the
Doubao deliverables then inspected IMAGE BY IMAGE, defects fixed per
material. New tool: `tools/defringe-cutout.mjs` (hue-family defringe for
industry cutouts; snapshot-sourced — the first in-place attempt cascaded
into streaks — with nearest/darkest/median source modes and an optional
fade for unsourceable spill). The doubao driver gained DB/BG_HUE/
FRINGE_MAX overrides and the transparent accept now runs REAL E1
(fringe-max 0.005) instead of the disabled 1.

| material | defect found | fix | verdict |
|---|---|---|---|
| headphones-yellow-bg | the yellow spill baked OPAQUE across the band's inner face (~63k px, deep wash — not a thin rim) | **desat mode (the owner's detail gate): the spill is chroma over the product's own luminance — desaturate to neutral, keep V; the median recolor flattened the leather grain/perforations/slider detail (measured: the desat retains 127% of the original's HF texture energy in the treated band, vs the flat fill losing it)** | E1 **PASS at 0.5%**; dark-bg visual clean, texture intact |
| perfume-pink-bg | pink semi fringe on the bottle edges | defringe nearest, band 12, srcR 8 | E1 **PASS**; visual clean |
| sneaker-red-bg | pink haze on the white midsole rim | defringe nearest, band 12, srcR 6, no fade (the red knit is bg-family by color — untouched, the documented undecidable) | E1 1.2% (31 px, the knit's own blend) — exemption + visual PASS |
| sneaker-soft-bg | edges clean (bg near-white); F6 peaches carried | none needed | visual PASS |
| display-multi-object | warm bg fringe + low-sat warm band the hue test missed (E1's channel-tol catches what hue-family misses — the two criteria disagree exactly on warm-grey) | defringe nearest, satMin 0.08 | E1 10.8% flagged — the flagged px are visually indistinguishable from the shoes' own warm shadows (undecidable class) — exemption + visual PASS (2× zoom clean) |
| watch-gray-bg | none — Doubao solved what u2net couldn't | none | E1 0 px; **the historical SKIP upgrades to PASS** |
| sneaker-urban-bg | STRUCTURAL: the trouser leg shipped as product (black fabric ≡ black swoosh — not fixable by color) | `tools/region-keep.mjs` (the F13 card-declared region shape) + auto-traced hem (per-column dark-block end) → polygon keep + feather; corner trimmed off the canvas top | all clauses except E1 9.0% (grey pavement ≡ white shoe — undecidable) — exemption + visual PASS; **the historical SKIP upgrades to PASS** |

All seven deliverables re-recorded as `2026-11-08-<stem>/`. T04/T05/T07
re-run on the fixed inputs (T02RUN=2026-11-08) same day — see their
records. Instrument lesson: E1's channel-tol and the decontam's
hue-family test disagree on low-sat warm bands — when they disagree,
VISUAL decides (the undecidable rule held three times today).

## The detail-preservation principle (the owner gate, 2026-11-08)

The first fix removed the fringe but flattened the treated region's
texture — the owner's review caught it: compare against the RAW, not
just the bg. The raw's spill carries the product's texture UNDER the
chroma, so the correct operator is **chroma-only removal (desat, V
kept)**, not recolor-from-neighbor. Recolor stays for px with no
structure to keep (--fade regions) and for the thin edge bands where
the neighbor IS the surface. Where a raw region is genuinely blown
(no luminance structure survives), the reconstruction route is the
engine's `heal` op (multi-scale PatchMatch — the 无中生有 capability);
the headphones needed none of it (texture retained 127%). This card is
the standing test case for that capability ladder:
desat-preserve → recolor → heal.
