# Skill: 人像基础精修 (portrait basics) — portrait-001 [BLOCKED]

**Status**: the skin-smooth step is BLOCKED by the denoise-nlm software
defect (S1 in defects.md — the 8-bit application is a near-no-op). The
crop/exposure steps work (the params: the ID crop = the scene placed at
1.35× centered on the face; the exposure +0.04 lifts 4–6/255 without
clipping).

**For the human** (manual PS, unaffected by the defect): Filter → Noise →
Reduce Noise (strength ~55, preserve details ~35), then the exposure
layer at +0.15 with the highlights watched, then the 3:4 crop.
