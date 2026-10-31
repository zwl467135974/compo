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
