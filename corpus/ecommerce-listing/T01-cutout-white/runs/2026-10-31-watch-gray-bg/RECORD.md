# Run — 2026-10-31 — watch-gray-bg

- **material 材料:** ../materials/raw/watch-gray-bg.jpg (sha256 4c249a0c…, T1)
- **model 模型:** u2net → 24×28 px speck; u2netp → 205×207 px fragment. **Both fail.**
- **executor 执行者:** agent (interactive attribution loop)

## Op chain 算子链

```
compo new . --width 800 --height 800
apply: white base + subject (native 1200×872)
compo cut-subject --model u2net   → mask bbox 24×28   (buckle speck)
compo cut-subject --model u2netp  → mask bbox 205×207 (fragment)
COLORKEY: node tools/color-key-mask.mjs --tol 14        → band keyed OUT (band ≡ bg color)
COLORKEY: node tools/color-key-mask.mjs --tol 12 + smoothness gate → bg JPEG noise keyed IN (77% cover)
render → accept with --bg-clue
```

## Instrument verdict 验收结论

FAIL — twice, honestly:
1. First verdict PASS was a **false pass**: the garbage mask shipped the raw
   photo's gray background INSIDE the content bbox, where clauses 2–4 are
   structurally blind. → Instrument fix (attribution event, clause 8):
   `--bg r,g,b --bg-tol N --bg-max F` fingerprints the material's background
   color; the false pass now reads bg-clue 67.8% > 2% → FAIL.
2. Final verdict FAIL — background not removed. See verdict.json.

## Human clauses 人工条款

not judged — the deliverable is invalid before review.

## Attribution 归因

1. **capability gap — ML matting fails on low-contrast subjects.** White
   product on light-gray studio bg: u2net latches onto a buckle speck,
   u2netp finds a fragment. birefnet_lite is the documented tier for hair/
   translucency — not bundled (models/ ships u2net + u2netp only), untested.
   → gap-list candidate: bundle/verify birefnet_lite; skills/cut-subject.md
   needs the trap "low-contrast subject: ML may return specks — check the
   mask bbox before trusting it" (the probe bbox 24×28 WAS the tell).
2. **agent-surface gap — no magic-wand / color-key op.** The UI has the
   wand (skills/magic-wand.md); the op surface has nothing — the agent had
   to bring its own color-key tool (`tools/color-key-mask.mjs`). For
   uniform backgrounds color-keying is the PS-correct move and should be a
   first-class op. → gap-list candidate.
3. **material limitation — band color ≡ background color.** The watch band
   (gray 215–225) overlaps the backdrop (218): pure color separation is
   impossible, and even the bg-clue clause is undecidable (a LEGIT
   deliverable also contains band-gray). The smoothness gate (studio bg is
   flat; leather has texture) helps but JPEG noise breaks it at SMAX 2.5.
   → this material is pen-tool territory (human-grade manual path); re-tier
   T1 → HARD, reshoot against a contrasting bg for agent-flow purposes.
4. **instrument blind spot (fixed in-run).** Content-bbox exemption let an
   un-cut photo pass. Clause 8 added; the calibration set gains a fixture.

## Outcome 结果

**FAIL — attributed.** 1 material re-tiered, 2 gap-list candidates, 1
instrument clause added. The campaign loop caught a false pass — the
instrument is now stricter than before the run.
