# RECORDS — T03 版式 A/B 执行记录

## 2026-11-15 — run 1: FAIL — THE THIRD OCCURRENCE OF THE HELPER-X BUG

- The gen-themes textLayer hardcoded `x: 0` (the T03-phases lesson's
  THIRD occurrence): all names/captions rendered at the canvas's far
  left. Fixed: the helper honors `t.x`.

## 2026-11-15 — run 2: FAIL — the hierarchy-level discovery

- The dark theme's sub/captions read 0% under the >200 light-ink test:
  the SECONDARY type is deliberately mid-contrast (170-182) — the
  hierarchy by design. The ink test is declared PER LEVEL: the primary
  type at >200, the secondary at >165 on the dark theme (the dark bg
  reads ~30; a missing text also reads ~30 — the separation is the
  bg-vs-text gap, not the absolute level).

## 2026-11-15 — final: **PASS 2/2 themes, BATCH PASS + human gate PASS**

- The light and dark themes read as the SAME documentation: the
  structure identical, the register inverted, the badges (the identity
  device) unchanged across the swap, the type legible at both
  hierarchies. **Human gate PASS.**

## The ladder 评级

- Theme set: **PASS** — the register swap measured per element with
  polarity-aware, hierarchy-level bands.

## Lessons (standing practice)

- The helper-x bug is now a THREE-TIME pattern (T03-phases, T02-ops,
  T03-theme-ab): every gen's text helper must honor the passed
  placement — the check is one grep at write time.
- The ink clauses are polarity- AND hierarchy-aware: the primary type
  and the secondary type carry different declared levels, per theme.
