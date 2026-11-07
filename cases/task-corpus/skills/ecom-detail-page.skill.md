# Skill: 详情页拼图 (detail-page assembly) — ecom-002

**For the agent**: assemble the modules bottom-up in the manifest order,
the canvas = the EXACT sum of the module heights (no orphan margins), each
module placed at its cumulative y. The acceptance probes run in the
DELIVERABLE's frame: every expected-color region and text band is probed
at the PLACED coordinates (material y + the module offset).

**For the human**: the PS workflow — new canvas at the module stack height,
place each module flush to the previous (the move tool + snap), the seam
check = no white rows at the boundaries.
