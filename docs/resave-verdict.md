# The PS re-save verdict — D1's artist step

[English](resave-verdict.md) | [中文](resave-verdict.zh-CN.md)

D1 (real-file fidelity) closed 2/6 at the strict gate; the other four files'
residuals are fully characterized (ROADMAP round 38). One of them — whether
卡牌数字's text band and 我超勇猛's bands are trustworthy at all — is a
Photoshop question, not an engine question: the stored composite must be
compared against what Photoshop itself serializes for the SAME layer stack
today. This kit runs that comparison; the artist runs Photoshop.

## Protocol (10 minutes)

1. Open the original file (卡牌数字 / 我超勇猛) in Photoshop.
2. `File → Save a Copy` (or Save As) as **PSD**, with **Maximize
   Compatibility checked ON** — the stored composite is what we compare.
3. Run:
   ```
   npx tsx scripts/resave-verdict.ts <original> <resaved> [our-render.png]
   ```
   (`our-render.png` is optional; the D1 dirs hold ours under `scratch/`,
   e.g. `scratch/d1-游戏内-卡牌数字/render.png`.)
4. Read the verdict block and paste it (with the evidence sheet) into the
   ROADMAP D1 row.

## What the three outcomes mean

- **RESIDUAL RESOLVED** — the re-saved composite matches our render at the
  strict gate: the old stored composite was stale; the file passes against
  its own re-save.
- **PHANTOM CONFIRMED** — Photoshop's own re-save churns the stored
  composite at a magnitude comparable to our residual. The old composite is
  not a stable oracle; the residual vs it carries no defect information.
  Adopt the re-saved file as the oracle and re-score.
- **RESIDUAL REAL** — the re-save is stable where we still differ: the
  engine work item stands (vscg gradient-stroke rasterizer for 消除星星,
  the clip×stroke seeded compositor for 我超勇猛).

## Evidence

Each run writes `scratch/resave-kit/out/<file>-sheet.png` (original |
re-saved | ours — the diff map ×8 beside them) and
`<file>-resave-diff.png`. 卡牌数字's current state (stored | ours | diff)
is pre-staged at `scratch/resave-kit/out/卡牌数字-current-sheet.png` —
the diff map shows the text band and the guide frame's line, exactly the
two regions the re-save is to adjudicate.
