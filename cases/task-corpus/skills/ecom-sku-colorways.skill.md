# Skill: SKU 色卡变体 (batch colorways) — ecom-004

**For the agent**: one base render + a hue-saturation adjustment layer per
SKU (the hue = N×60°). The structural acceptance metric is CHROMA-based
(the saturation stddev) — Rec601 luma legitimately moves under hue
rotation (red→cyan raises it). The geometry check = the coverage bbox.

**For the human**: PS's hue/saturation adjustment layer per SKU (the
colorize off), the batch export per the naming convention.
