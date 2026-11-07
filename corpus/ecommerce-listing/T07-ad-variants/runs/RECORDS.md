# Run records — T07 ad-variant ladder (2026-10-31)

5 materials × 3 variants = **15/15 PASS**. Per-material dir: 3 deliverables
+ the variants verdict; ladder in [../TASK.md](../TASK.md).

## Findings

1. **Consistency verified by hash** — each material's 3 variants carry an
   IDENTICAL subject-alpha sha256 (e.g. perfume 3a537a37 ×3): one product,
   N looks, proven at the pixel level.
2. One build error caught by the loader (variant-level vs material-level
   config lookup → text.content undefined refused loudly — the F11-family
   validation earning its keep).

## Outcome 结果

**T07 CLOSED — the direction's task queue T01–T07 is COMPLETE.**

## Re-run 2026-11-07 — the latest engine + the Doubao inputs (the owner gate)

All five materials × 3 variants re-run through `run-variants.sh`
(T02RUN parameterized; consumes `deliverable-transparent.png` — the
Doubao-route deliverable; the hardcoded `deliverable.png` was the stale
u2net iteration). **15/15 PASS**: dims, margins, text ink, the bg
pairwise-distinct, and the consistency clause — the subject bitmap
hashes IDENTICAL across each material's 3 variants (one product, N
looks, byte-stable through the 2026-11-07 engine). Deliverables +
verdicts per `2026-11-07-<stem>/`.

## Re-run 2026-11-08 — the defringed T02 inputs

All five materials × 3 variants (T02RUN=2026-11-08): **15/15 PASS**,
subject hashes byte-identical per material. Deliverables + verdicts per
`2026-11-08-<stem>/`.
