# T06 — batch normalize 批量规格化

Task card #6 of [ecommerce-listing](../README.md) — serial after T05
([PROGRESS.md](../PROGRESS.md)). Status: **closed 2026-10-31 — batch 5/5.**

The volume shape: N raw materials → N compliant 800×800 white-bg JPGs in
one batch invocation, with a machine-readable batch report. The per-item
pipeline is T01's (run-material.sh); T06 adds the batch loop and the
report — the agent's bread-and-butter listing job.

## Task 任务

- **Input 输入:** the 5 usable materials (watch/urban carry attributed
  skips from T01 — F3/F5/F7)
- **Deliverable 交付物:** 5 deliverables + `batch-report.json` — one row per
  item: input sha256, output path, size, instrument verdict, re-verified
  flag
- **Acceptance 验收:** the batch itself — every row re-verified by an
  INDEPENDENT instrument pass (white-bg.mjs re-run on the final file, not
  the run's stored verdict), and the report complete (no row missing any
  field)

## Result 结果

**batch 5/5 — every row pass, every row re-verified independently.**
Report: [batch-report.json](batch-report.json); deliverables under
[deliverables/](deliverables/).
