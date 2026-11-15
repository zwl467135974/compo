# MATERIALS — portrait-highend 素材登记 (2026-11-15)

Selection discipline: real photos only; stock-watermark previews and
AI renders skipped. Inputs: beauty close-up portraits with visible
skin texture (the high-end craft's working surface). All files
sha256-pinned in SHA256SUMS.

## raw/ — the retouch source

| file | source | license | note |
|---|---|---|---|
| raw/portrait-freckles.jpg | https://www.pexels.com/photo/woman-with-freckles-16694822/ (w=1600, 1600×1067) | pexels | the freckled face in grass — visible skin texture (the preservation target) + tonal patches (the even-out target) |

## reference/ — the craft conventions (reference-only)

| file | source | license | note |
|---|---|---|---|
| reference/fs-recipe-chart.jpg | https://photoshopcafe.com/wp-content/uploads/2015/01/FSchart.jpg (953×462) | reference-only | the Apply Image recipe chart (8-bit subtract, scale 2, offset 128) — exactly the convention the engine's `frequencySeparate` implements (high = (orig−low)/2+128, Linear Light) |
| reference/fs-layer-stack.jpg | https://photoshopcafe.com/wp-content/uploads/2015/01/Image_06.jpg (545×752) | reference-only | the layer-stack structure (Colour & Tone / Detail & Texture, Linear Light) — the engine's 低频/高频 split mirrors it |
| reference/fs-tutorial-hero.jpg | https://photoshopcafe.com/wp-content/uploads/2015/01/frequency-separation.jpg (254×255) | reference-only | the tutorial's hero frame |

Source tutorial: PhotoshopCAFE — Frequency Separation Tutorial
(https://photoshopcafe.com/tutorial/frequency-separation.htm, Colin
Smith). Images used as craft references only (不得二次分发).
