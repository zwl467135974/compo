# Skill: 效果图后期 (archviz post) — archviz-001

**For the agent**: the entourage RGBA overlays composite OVER the render
(the placements at the ground line); the vignette overlay = the stacked-
ellipse draw order LARGE-DARK-FIRST (each smaller ring paints lighter —
the center converges to ~0 alpha), and the ellipse must COVER the canvas
corners (rx ≥ the half-diagonal); the atmosphere baselines derive from the
RAW render (the probes hit the detail regions otherwise).

**For the human**: the vignette = the radial gradient from the corners
(darker at the edges), the entourage at the ground line with the scale
perspective, the analysis strip below the render.
