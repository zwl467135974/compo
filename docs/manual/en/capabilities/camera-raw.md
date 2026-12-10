---
id: camera-raw
kind: capability
status: done
family: tone-color
ui: 滤镜 › Camera Raw 调整…（在图层栈顶加一组调整层）；或双击 Camera Raw 调整层的缩略图
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Camera Raw filter; the difference: a subset of controls, without AI denoise or super-resolution — and here it is a live stack of adjustment layers, where Photoshop bakes the filter into pixels.
---
# Camera Raw adjustments

## When to use it

A camera-like grade in one panel: exposure, contrast, highlights/shadows/whites/blacks, temperature and tint, the HSL mixer (eight bands of hue, saturation and luminance), the parametric curve, the three primaries, colour grading — and, from the Filter menu, clarity, sharpening, denoising and the optics rows (distortion, chromatic aberration, purple and green fringing, vignetting).

## Three steps

1. Two ways in. Filter › Camera Raw 调整… opens the panel and gives the document its own stack of adjustment layers (Camera Raw, the clarity curve, sharpen, denoise, lens correction, chromatic aberration, defringe, vignette, the shadow tint), at the top of the layer stack. A Camera Raw adjustment layer already in the document — made with the Layers panel's add-adjustment menu, or double-clicked there — opens the same panel reading and writing that layer
2. Move the sliders; the composite updates live
3. OK keeps the adjustment layers — no pixel layer is touched. Cancel puts the document back as it was; OK is one undo step

## Parameters

No standalone parameters — use the tool options bar or the menu value. The adjustment kind is `camera-raw`: the light and colour fields, `mixer` (eight bands of hue, saturation and luminance), `parametric` (shadows, darks, lights, highlights), `calibration` (the hue and saturation of each primary), `grading` (shadows, midtones, highlights, global, plus blending and balance); a field at 0 is not written.

## Traps

- The panel opened on an adjustment layer offers only the six sections the kind carries: 光 (light), 颜色 (colour), 混色器（HSL） (the mixer), 参数曲线 (the parametric curve), 校准 (calibration) and 颜色分级 (grading). Clarity, sharpening, denoising, the optics rows and the shadow tint live on the panel's own layers, so they come only with the Filter menu's stack
- On a layer it was opened on, the panel keeps every field the layer came with — the ones it does not show included; OK without a moved slider leaves the layer as it was
- The stack the Filter menu adds sits at the top of the layer stack and grades every layer below it — to grade one layer, clip these layers to it (see `clipping-mask`)
- The panel reads its rows back from its own layers; a layer deleted by hand is made again at its defaults the next time the panel opens

## Difference from Photoshop

Same as Photoshop's Camera Raw filter; the difference: a subset of controls, without AI denoise or super-resolution — and it is a live stack of adjustment layers here, where Photoshop bakes the filter into pixels.

## Verify

```
compo probe <dir> --at 320,240
```
