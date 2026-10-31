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
