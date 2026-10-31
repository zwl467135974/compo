# Run — 2026-10-31 — sneaker-urban-bg (T3a)

- **material 材料:** ../materials/raw/sneaker-urban-bg.jpg (sha256 ff8e3d94…, T3)
- **model 模型:** u2net — **wrong subject**
- **executor 执行者:** agent (run-material.sh driver)

## Op chain 算子链

```
run-material.sh sneaker-urban-bg 1200 1500 48,41,29 40
```

## Instrument verdict 验收结论

FAIL — occ 1.0×0.42 (under the anti-speck floor) and parts 2. The verdict
numbers are almost beside the point: the deliverable is a brown blob of
PAVEMENT, not the shoe.

## Human clauses 人工条款

not judged — wrong subject invalidates everything downstream.

## Attribution 归因

1. **capability gap — subject ambiguity in cluttered scenes.** A white
   sneaker on a Berlin street (dark pavement, curb, reflections): u2net
   latched onto a road fragment instead of the shoe. Not a mask-quality
   issue — a WRONG-SELECTION issue, which no amount of cleanup can repair.
   The ML tier needs promptable context for cluttered scenes (a box hint or
   a point hint — SAM-style; or birefnet_lite's stronger prior). →
   gap-list candidate: promptable matting (box/point hint on cut-subject).
2. **contrast irony:** the watch failed on TOO LITTLE contrast (white on
   gray); the street shot failed on TOO MUCH scene complexity. The two
   failure modes bracket the ML tier's envelope — T1 uniform-bg materials
   sit safely inside; T3 scenes need either product isolation hints or
   human path work.

## Outcome 结果

**FAIL — attributed (model gap, wrong subject).** Material stays T3;
agent-flow usage waits on the promptable-matting gap or a human path.
The deliverable + verdict ship as evidence.
