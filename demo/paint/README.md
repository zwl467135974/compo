# The portrait colouring pipeline (`demo/paint/`)

[English](README.md) | [中文](README.zh-CN.md)

Everything the painted portrait in `demo/portrait.compo` is made of, in the
order it runs. The rule the whole pipeline obeys: **the photo is only ever
READ for measurement** — every output pixel is a flat colour, a mask value or
a stroke; no photo colour is ever copied.

| stage | script | what it writes into the project |
|---|---|---|
| measure | `../parse-map.ts` | `demo/genesis-face/parse-labels.png` — the face parser's 19-class label map at native resolution (~1 label per document pixel) |
| A regions | `a-regions.ts` | `images/skin.region.png`, `hair.region.png`, `cloth.region.png` — the class shapes, hole-filled, the hair\|skin and cloth\|skin boundaries snapped to the photo's luminance step, every region cut on the photo's straight bottom edge |
| C tone curves | `c-layers.ts` | `p-cloth`, `p-hair`, `p-skin` (opaque bases) + `*-t1..t5` stop layers: each a solid colour from the region's measured luma→rgb curve, masked by the cumulative share of a smoothed luminance field (`images/<region>.t<k>.png`); `palette` → `../genesis-face/paint-params.json` |
| E features | `e-features.ts` | `p-features` — brows, eyes, nose, lips, ears' tint, earrings, the necklace |
| G line art | `g-ink.ts` | `line-art` — reconciled with the paint by geometry (the pre-reconciliation ink stays as the hidden layer `ink-original`) |

Reading tools (nothing here touches the project): `layer-sheet.ts` (every
layer alone over magenta), `pair-crop.ts` / `zoom.ts` (photo vs ink vs paint
at any scale), `probe.ts` / `probe-labels.ts` / `sample.ts` (pixel read-outs),
`calibrate.ts` (render vs photo, per region: the mean signed and absolute RGB
difference), `dump-px.ts`, `inspect-features.ts`.

Run it:

```sh
npx tsx demo/parse-map.ts          # once (needs models/face-parse-r18.onnx)
npx tsx demo/paint/a-regions.ts
npx tsx demo/paint/c-layers.ts
npx tsx demo/paint/e-features.ts
npx tsx demo/paint/g-ink.ts
npx tsx demo/paint/calibrate.ts    # the numeric check
npx tsx demo/restore-workbench.ts && npx tsx demo/live-look.ts   # the live-view render
```

## Retired

`demo/coloring-*.ts`, `demo/selfiter-*.ts`, `demo/measure-eyes.ts`,
`demo/ear-stray-erase.ts` are the first colouring attempt (rectangular
patch layers). Their layers no longer exist in the project, so they fail if
run; they stay for the record — see `docs/coloring-retrospective-2026-11-24.md`.

## Notes that cost time

- `@napi-rs/canvas`: `ctx.clip(path, 'evenodd')` is a no-op, and
  `destination-in` under a translated context either does nothing or erases
  everything — clip before drawing, with a single consistently wound outline.
- `lib.ts`'s `dilate` / `erode` are exact square filters; `blurField` is 8-bit
  (masks and 0..1 fields), `gaussFloat` / `boxBlurF` are full-precision (any
  field).
