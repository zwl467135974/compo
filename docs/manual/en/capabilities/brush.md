---
id: brush
kind: capability
status: done
family: draw-type
op: strokePath
ui: 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量，见过笔之后多出「压感尺寸」「压感不透明度」两个勾选框；细调在「v2 设置…」
verify: compo probe <dir> --at 100,20
scenario: stroke
expect: point[0].r>200;point[0].g>200;point[0].b>200
ps: Size, hardness and opacity as in Photoshop's brush; the default paint engine adds pressure size, flow, scatter, texture, smoothing, symmetry and presets.
---
# Brush

## When to use it

Add pixels, paint masks, draw freehand. On a mask it changes luminance, not colour.

## Three steps

1. Pick the brush and set size and hardness
2. Drag on the canvas
3. 0 hardness for transitions, 100 for hard edges

## Parameters

No standalone parameters — use the tool options bar or the menu value.

Hand painting runs on a single brush engine, and every stroke leaves a record of it (since 2026-11-30 — `src/paint/hand-strokes.ts`):

- the paint engine (v2) — the editor's brush and eraser engine: pressure size, flow, scatter, texture, canvas grain, smoothing, symmetry and the mixer (「v2 设置…」), with selections and lock-alpha carried on the record (format 27; a selection too large for the row-delta form rides compressed, format 29) and masks painted as opaque gray planes (`target: "mask"`, format 28). Canvas grain rides every target — pixels, the eraser and masks (as luma) — with only the ink textured, and its record carries `grain` beside the brush (format 30); on a mask the mixer paints as the plain brush. Mixer and canvas-grain strokes land in one pass when the pen lifts — no live preview. It is also the engine behind strokes-as-data (`layer.strokes`, `setStrokes`, `addStrokes`), the op channel's `bake: "native"`, and the portrait line's strokes. Its record replays identically through the engine
- legacy compatibility fallback (under the hood, no user toggle) — the older density brush (`src/paint/stroke.ts`) stays only for `strokePath { tool: "brush" }`, older `bake: true` / `"ts"` recipes, historical `density` records, and narrow editor fallbacks: a selection whose compressed form is still longer than the larger of an eighth of the plane and 262,144 bytes, or a stroke painted before the wasm finishes booting. Those leave `density` records, replayed by the density brush

The record says which route painted; a correction (图层 › 「提交修正…」) carries them all, and 文件 › 导出笔画记录… exports the engine's.

Pen pressure and pen pose (since 2026-12-07 — `editor/src/pen-input.ts`):

- Only a pen's pressure is followed, and a pen's eraser end counts as the pen. A mouse or a finger has none and paints at full pressure — the 0.5 a browser reports for a held mouse button is not pen pressure; a pen sample with no reading (0 or not a number) paints at full pressure too
- 「压感尺寸」 and 「压感不透明度」 in the options bar appear only once a pen has been seen since the editor was opened, and only while the brush or the eraser is active; a mouse user never sees them, and nothing is remembered for the next launch
- The two boxes never appear while a press is held: when the pen's first event is a press, they wait for that stroke to end (released, cancelled by the browser, or the window losing focus) — their appearing can add a line to the options bar and move the canvas down, and a stroke must not be mapped through a canvas that moves under it (that first stroke used to land 19 px off). A pen that only hovers in brings them up at once; the canvas then moves once at most, with no press in flight
- 「压感尺寸」 in the options bar is the dialog's 「尺寸控制」, not a second switch beside it. The box is ticked exactly while the size control is 笔压力 (or no control is chosen and a size curve is drawn — the curve implies pen pressure): ticking it writes 笔压力, unticking writes 关; choose 渐隐, 笔倾斜 or 关 for the size control in the dialog and the box clears, while the size still follows that control — tick it again and the control becomes 笔压力. 「压感不透明度」 and the control on the dialog's 「不透明度曲线」 row work the same way
- In 「v2 设置…」 each channel (size, opacity, flow) picks its own control: 关, 笔压力, 渐隐（出锋）, 笔倾斜, 笔杆旋转, 滚轮. 关 is off — a drawn curve does not apply either; a curve needs a control. The 「尺寸控制」 select and the 「尺寸曲线」 row are one value: change either and both follow
- The 「角度与圆度」 section: 「角度控制」 is the six above plus 「初始方向」 (the tip turns to the direction the stroke set out in) and 「方向」 (it turns with the stroke's current direction); 「圆度控制」 is the six. Each takes its jitter, roundness also takes 「最小圆度 %」, and 「翻转 X / Y 抖动」 flips the tip at random from point to point. With 笔倾斜 as the roundness control the flatter the pen the narrower the tip — without a tablet, try it with 「画笔姿态」
- A pen's eraser end erases while the brush or the eraser is active: no switch of tool, the stroke lands as an eraser stroke (pressure still follows the pen), the tool stays as it was and the record says it erased. A barrel button is not the eraser end
- Ink from the first touch: a press with no drag leaves one tip, as in Photoshop (until 2026-12-07 it left one only with symmetry on)
- 「最小直径 %」 (how far the control and the jitter may thin the tip), 「倾斜缩放 %」 (with 笔倾斜 as the size control, the further the pen tilts the flatter the tip) and 「画笔投影」 (the tip foreshortens along the tilt and turns with the barrel) sit under shape dynamics
- 「画笔姿态」 lets someone without a tablet try a pen's pose: tick the box in front of an axis and the slider's fixed value is used instead of the pen's live one. It is part of the brush spec and is applied by the engine, so the replay matches what was painted
- A stroke's record carries the pen's tilt, barrel angle and wheel (`tiltX` / `tiltY` / `rotation` / `wheel`), and replays to the byte; a mouse's record carries `x, y, pressure` only, as before

## Traps

- Low flow builds up with every pass — count your strokes
- A stroke painted inside a selection or under lock-alpha carries both on its engine record (format 27) and replays as it was painted; a `density` record does not — a legacy stroke painted inside a selection is exact again only under the same selection
- Colour is meaningless on a mask — only luminance counts
- Pressure is followed from a pen only: a mouse or a finger paints at full pressure, and the 0.5 a browser reports for a mouse is not pen pressure; 「压感尺寸」 and 「压感不透明度」 appear in the options bar only after a pen was seen since the editor was opened
- A control set to 关 is off — a drawn curve does not apply; a curve needs a control (pen pressure, pen tilt, …)
- 「压感尺寸」 stands for 笔压力 alone: with 渐隐 or 笔倾斜 chosen in the dialog the box is clear and the size still follows that control — a clear box does not mean size dynamics are off

## Difference from Photoshop

Size, hardness and opacity behave as Photoshop's brush does. On the default engine the brush also takes pressure size, flow, scatter, texture, smoothing, symmetry and presets (「v2 设置…」). A mouse paints at full pressure, as in Photoshop; compo's two pressure tick boxes appear only after a pen was seen since the editor was opened.

## Verify

```
compo probe <dir> --at 100,20
```
