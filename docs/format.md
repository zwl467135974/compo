# The `.compo` project format

[English](format.md) | [中文](format.zh-CN.md)

Versions 1–7. v2 adds groups, clipping masks and layer effects; v3 adds folder
masks; v5 adds deep pixels (16-bit PNG / EXR / Radiance .hdr layer images);
v6 adds the pattern-overlay blend field; v7 adds frame animation (GIF
timelines); v12 adds the document timeline (keyframe animation — the
Genesis track's 时间维, docs/genesis.md); v25 adds solid-colour layers; v26
adds a raster transform's recipe `input`; v27 lets a stroke record carry the selection and the transparency lock it was painted under; v28 lets an engine record say it painted a layer mask (`target: "mask"`); v29 lets a stroke record carry a zlib-compressed selection; v30 lets a stroke record carry the grain it was painted under — all optional fields. v1 documents remain readable and older readers reject newer versions
loudly.

A `.compo` project is a **directory**:

```
scene.compo/
  manifest.json          ← the whole document (layers, order, settings)
  images/
    <layerId>.png        ← layer pixels (straight RGBA8 — or RGBA16: deep)
    <layerId>.exr        ← HDR layer pixels (linear-light half-float, v5)
    <layerId>.hdr        ← HDR layer pixels (Radiance RGBE, v5)
    <layerId>.mask.png   ← optional raster masks (grayscale, always 8-bit)
```

Everything except pixels lives in the manifest. Agents edit the manifest;
pixels arrive as PNG files (generated, imported, or exported from other tools).

## manifest.json

```jsonc
{
  "format": "compo-project",
  "version": 1,
  "canvas": { "width": 512, "height": 512 },
  "layers": [ /* bottom-to-top */ ]
}
```

**Canvas flags.** Two optional booleans tell the renderer which document model
the pixels came from (both set by the PSD importer, both default off):
`linear: true` marks a 32-bit document — its samples are linear light and
unclipped, so adjustments evaluate there (stops/offset/gamma on the linear
sample, unclamped levels progress, the channel mixer in ink values) before
re-encoding; `gray: true` marks a grayscale document, whose samples live in
the gray working space (Dot Gain 20%, a ~1.73 power rather than 2.2) — only
Exposure's linearization can see that difference.

### Layer record

```jsonc
{
  "id": "sun",                       // unique, stable — agents reference layers by id
  "name": "Sun glow",                // optional, human-facing
  "kind": "image",                   // "image" | "adjustment" | "solid" (v25)

  // image layers:
  "imageFile": "images/sun.png",     // relative to project root, forward slashes
  "transform": {                     // optional; any field may be omitted
    "x": 176, "y": 96,               // top-left of the layer rect, pre-rotation (default 0, 0)
    "width": 160, "height": 160,     // placement size (default = source's natural size)
    "rotation": 0,                   // clockwise degrees around the rect center
    "flipX": false, "flipY": false
  },

  // adjustment layers (no imageFile):
  "adjustment": { "type": "exposure", "exposure": -1.4 },

  // solid layers (v25, no imageFile): a flat colour over the canvas or the transform rect
  "solid": { "color": [255, 214, 0] },

  "recipe": { /* optional, any version: how the layer was made — see Solid layers */ },

  "visible": true,                   // default true
  "opacity": 1,                      // 0..1; on adjustment layers = adjustment strength
  "fillOpacity": 1,                  // 0..1; PS "Fill": scales the layer's OWN pixels
                                     // but not its layer effects — a solid at 0 is a
                                     // pure shadow/glow carrier
  "blendMode": "screen",             // see below; "normal" on adjustment layers
  "madeBy": "owner",                 // optional: "owner" | "agent" — who made the layer (see Provenance)
  "touchedBy": ["agent"],            // optional: who else has written to its pixels or mask
  "mask": {                          // optional, both kinds
    "file": "images/sun.mask.png",
    "enabled": true,
    "linked": true                   // v1: masks always follow the layer transform
  }
}
```

### Semantics

**Order.** `layers[0]` is the bottom. Adjustment layers remap everything
composited *below* them inside the document.

**Transforms are non-destructive.** Source PNGs are never modified; the
transform places them in document space. Scale up today, scale back down
tomorrow — full resolution survives.

**Masks.** Grayscale; **white = reveal, black = hide** (luma → alpha).
Image-layer masks are *linked*: they follow the layer transform exactly.
Adjustment-layer masks stretch to the full canvas — a mask and the canvas
disagreeing on size is a silent bug agents shouldn't have to debug.
*Unlinked* (additive, v3): `mask.maskLinked: false` plus
`mask.maskPlacement: {x, y, width, height}` keeps the mask in its own
document-space rect — it no longer follows the layer transform (the editor's
mask-unlink, and how PSD import carries masks that live at their own rect;
`compo_apply`'s `setMask` takes the same `maskPlacement`). `.dpx` (DPX, SMPTE 268M — uncompressed 10-bit printing-density log RGB, the film-scanner framing; RLE-compressed and little-endian files reject loudly) stages as a deep layer too.

**Blend modes.** `normal · dissolve · darken · darker-color · multiply ·
color-burn · linear-burn · lighten · lighter-color · screen · color-dodge ·
linear-dodge · overlay · soft-light · hard-light · vivid-light ·
linear-light · pin-light · hard-mix · difference · exclusion · subtract ·
divide · hue · saturation · color · luminosity` (27 — the PS set) — the
separable ones follow the SVG/canvas compositing spec (the last four are the
non-separable hue/sat/color/lum operators). `dissolve` dithers the layer's effective alpha to 0/1 at a
document-coordinate hash (identical in both engines, stable under tiling);
`darker-color`/`lighter-color` pick the whole color by the channel-sum
comparison. Adjustment layers take any of them:
the adjusted backdrop is blended back through the mode, with the layer opacity
acting as the adjustment strength.

**Blend If (混合颜色带, additive, agent-only v1).** A layer field
`blendIf: { this?: {black?, white?, feather?}, under?: {...}, channel? }` —
PS Blend If: per-pixel gray-range gates multiplying into the layer's
effective alpha. `this` gates the layer's own luminance (or the `channel`:
red/green/blue), `under` gates the backdrop's luminance under each pixel;
each range reveals [black, white] with `feather` softening both edges
(luma units). Blend-if layers composite per-pixel (the W3C formula over
every separable mode — the pipeline path cannot read the backdrop);
non-separable modes refuse loudly; plain image layers only, no effects
(flatten first). Deep documents gate the same way (blendDeep).

**Adjustments.**

| type | fields | ranges |
|------|--------|--------|
| `exposure` | `exposure` (stops) | −10..10 |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` | 0..254 / 1..255 / 0.01..10 / 0..255 / 0..255 |
| `curves` | `points: [{x,y}]`, `channels?: {red?, green?, blue?}` (each a point list) | 2..32 points, x/y 0..255; a natural cubic spline through the points (Photoshop's own curve). Per-channel curves run first, the composite one on top |
| `hue-saturation` | `hue`, `saturation`, `lightness`, `colorize?` | ±180° / ±100 / ±100 (HSL); `colorize` makes hue/saturation absolute (PS 着色) |
| `threshold` | `level` | 1..255; PS grayscale luma below → black, at/above → white |
| `posterize` | `levels` | 2..255 tonal steps per channel |
| `channel-mixer` | `monochrome?`, `red?`/`green?`/`blue?`/`gray?` (each `{red, green, blue, const}`) | % weights −200..200; absent rows pass through untouched |
| `photo-filter` | `color` [r,g,b], `density`, `preserveLuminosity?` | 0..100; one linear-light D50 matrix, luminance-normalized when `preserveLuminosity` |
| `selective-color` | `relative`, `ranges: {reds, yellows, greens, cyans, blues, magentas, whites, neutrals, blacks}` (each `[c, m, y, k]` percent) | −100..100; `relative` scales the ink shift by the ink present, otherwise by the room it has |
| `vibrance` | `vibrance`, `saturation?` | −100..100; boosts low-saturation pixels most; `saturation` is PS's paired slider applied first |
| `brightness-contrast` | `brightness`, `contrast`, `legacy?` | −255..255 / −100..100; `legacy` uses the classic 259-slope formula |
| `invert` | — | — |
| `gradient-map` | `stops` (`pos` 0..1 ascending, `color` [r,g,b]), `reversed?` | 1..32 stops |
| `black-white` | `red`, `green`, `blue` (legacy 3-band) or `reds`, `yellows`, `greens`, `cyans`, `blues`, `magentas` (PS's six bands, percent), `tintColor?` [r,g,b] | weights 0..2 / 0..300 %; the tint blends like the Color mode (tint hue+sat at the grey's luminosity) |
| `color-balance` | `shadow`, `mid`, `highlight` (each [c-r, m-g, y-b]), `preserveLuminosity?` | −100..100 |
| `gaussian-blur` | `radius` | 0.1..250 document px |
| `motion-blur` | `angle`, `distance` | −90..90° / 1..2000 px |
| `progressive-blur` | `from`, `to`, `startX?`, `startY?`, `endX?`, `endY?`, `radial?`, `inverted?` | blur px 0..250 at the ramp line's start/end; the line defaults to 35%-down → foot of the canvas and is dragged on-canvas in the editor; `radial` ramps outwards from the start to the circle through the end |
| `field-blur` | `pins` (1..32, x/y/blur), `bokeh?` | 1..32 pins, blur 0..250 px; the radius map is the inverse-distance-squared weighting over them — one pin blurs uniformly, as in PS's Blur Gallery |
| `wave` | `generators?`, `wavelength: [min,max]`, `amplitude: [min,max]`, `shape?`, `undefinedAreas?`, `seed?` | generators 1..64 (default 4); wavelength px >= 1; amplitude px 0..999; shape sine\|triangle\|square (default sine); undefinedAreas clamp\|wrap\|transparent (default clamp); seed >= 0 (default 7). PS Wave: N seeded generators displace x along y and y along x, averaged — the integer hash is identical across engines, so a seed displaces the same everywhere |
| `tilt-shift` | `blur`, `angle?`, `center?`, `band?`, `falloff?`, `bokeh?` | a fully sharp band across the falloff direction (angle 0 = horizontal band, blur above/below; ±180°); blur 0..250 px ramps linearly from the band's edges out to the falloff distance; center/band/falloff 0..1 of the axis span, defaults 0.5/0.2/0.3 |
| `iris-blur` | `cx`, `cy`, `rx`, `ry`, `blur`, `angle?`, `feather?`, `bokeh?` | PS Blur-gallery Iris (光圈模糊): an elliptical sharp core (semi-axes rx/ry around cx/cy, rotated ±180°) — the radius stays 0 inside, ramps across a feather ring (0..1 of the smaller semi-axis, default 0.5) and holds the full blur (0..250 px) beyond; the radius map rides the same variable-radius sampler as field/tilt-shift |
  `bokeh` (PS Blur-gallery Bokeh Effects, all three gallery kinds): `{ brightness?, saturation?, threshold? }` 0..1 — highlights above the threshold floor keep their light and chroma through the blur (selected by peak channel, so saturated lamps qualify), the light spreads by the effect's full blur and lands weighted by the local blur fraction (absent in the sharp core)
| `radial-blur` | `amount`, `mode` (`spin`/`zoom`), `centerX?`, `centerY?` | the classic Radial Blur — 16 nearest samples averaged (the coarse sampling IS the look); spin = the arc, degrees 0..360 (the exact center stays); zoom = radial spread, percent 0..200; center defaults to the canvas's |
| `halftone` | `size`, `shape` (`circle`/`dot`/`line`), `contrast?`, `color?`, `background?` | the Halftone Pattern generator: a cell grid (`size` 1..128 px), each mark sized by its cell's mean luminance (contrast −100..100 reshapes around mid); marks in `color` over `background` (defaults black/white); alpha untouched |
| `camera-raw` | `exposure?` (±5 stops), `contrast?`/`highlights?`/`shadows?`/`whites?`/`blacks?`/`temperature?`/`tint?`/`saturation?`/`vibrance?` (±100), `calibration?` (6 primaries), `mixer?` (8-band hue/saturation/luminance arrays), `parametric?` (shadows/darks/lights/highlights), `grading?` (4 wheels + blending 0..100 + balance ±100) | Photoshop's own Camera Raw slider colors, from the measured tables below; contrast/highlights/shadows pick their tables by the image's own brightness |
| `add-noise` | `amount`, `gaussian?`, `monochromatic?`, `seed?` | 0.1..400; seeded = stable |
| `grain` | `amount`, `size`, `seed?` | 0..400 / 1..10 cell px; seeded |
| `vignette` | `amount`, `feather` | 0..1 strength, 0..1 falloff |
| `bloom` | `size`, `threshold`, `intensity` | 1..100 / 0..255 / 0..1 |
| `dither` | `matrix` (`bayer2`/`bayer4`/`bayer8`), `strength` | 0..1 |
| `scanlines` | `spacing`, `thickness`, `opacity` | 1..16 px / 1..spacing / 0..1 |
| `tonal-contrast` | `highlight`, `mid`, `shadow` | −100..100 each |
| `sharpen` | `amount`, `radius` | 0..100; 1..10 px unsharp mask |
| `denoise` | `strength` | 0..100; 3×3 median |
| `denoise-nlm` | `strength`, `preserveDetails?`, `colorNoise?` | 0..100 each (defaults 50/50); fast non-local means — 7×7 search window, 5×5 patches via integral images; luma denoises on Rec.601 Y, chroma (Cb/Cr offsets from Y) jointly with its own filter; `strength` sets the filter size (h = 2 + strength, in the 0..255 luma scale), `preserveDetails` damps h on structure (100 ≈ 10× less smoothing), `colorNoise` scales the chroma pass (0.4×..3× of the luma h; 0 leaves chroma untouched). The mix is the layer opacity |
| `lens-correction` | `distortion` | −100..100; ±100 moves corners 35% of their center distance (barrel ↔ pincushion) |
| `chromatic-aberration` | `amount` | 0..100; red samples radially inward, blue outward (shift grows with r², ~1.1 px at the corners at 100) |
| `defringe` | `purpleAmount`, `purpleHueLow`, `purpleHueHigh`, `greenAmount`, `greenHueLow`, `greenHueHigh` | amounts 0..100, hue ranges 0..360° (low > high wraps through red); in-band pixels pull toward their luma by amount × saturation |
| `lens-vignette` | `amount`, `midpoint` | −100..100 / 0..100; correction — ±100 is ±1.98 exposure stops at the corners (distance^4.3 falloff; midpoint < 50 reaches further in) |
| `calibration` | `shadowTint`, `redHue`, `redSaturation`, `greenHue`, `greenSaturation`, `blueHue`, `blueSaturation` | −100..100 each; shadows (l < 0.35) tint ±21.6° on the hue wheel, primaries rotate ±15° and scale saturation ±45% |
| `lens-effects` | `effect` (anamorphic/starburst/mist/prism/bokeh/volumetric) + the one-settings struct: `threshold` 50..100, `flareAmount`/`flareLength`/`flareBlue`, `starAmount`/`starLength`/`starPoints`/`starAngle`, `mistStrength`/`mistSize`, `prismAmount`/`prismCopies`/`prismOffset`/`prismAngle`/`prismBothWays`/`prismBlur`/`prismFringe`, `bokehRadius`/`bokehBrightness`/`bokehRing`/`bokehShape` (round/hexagon/oval/cats-eye), `volumetricAmount`/`volumetricDecay`/`volumetricLength`/`volumetricX`/`volumetricY` | the six optics run in linear light from the picture's own lights (a CPU port of Compositor's LensOptics): anamorphic streaks with coating blue-shift, aperture-diffraction starbursts, black-mist diffusion, prism ghosts with color fringe, shaped bokeh discs, and volumetric shafts — the godrays march toward the light (the picture's own brightest source by brightness-weighted centroid, or `volumetricX/Y` 0..1 pinned, −1 = auto), 32 samples with per-step decay on a downsampled proxy, tinted by the source's color. All fields additive-optional; absent rides the kernel defaults |

Blur, motion blur, lens correction and chromatic aberration move coverage;
they need the buffer dimensions (blur: deterministic 3-pass box; lens:
backward-mapped bilinear around the center; CA: per-channel radial
resampling); `denoise-nlm` reads neighbors too (integral-image NLM — the
cost is ~49 shifts × 2 passes of O(N) integral work, so it scales with
area, not radius). `add-noise`/`grain` are seeded (mulberry32), so the
pattern is stable across sessions.

`camera-raw` rides **Photoshop's measured Camera Raw tables**: 763 17³ RGB
LUTs (exposure −5..5, white balance 9×9, the ±100 stops, adaptive
contrast/highlights/shadows by image brightness, the 8-band HSL mixer,
calibration primaries, parametric curve, grading wheels), shipped as
`assets/camera-raw-tables.gz` (re-bundled from Compositor's MIT-licensed
`CameraRawTables.bin` — © Wonder Assembly LLC, measured from Photoshop).
Each nonzero slider becomes one blended stage; all stages compose into one
33³ LUT per settings+image, applied per pixel — trilinear over bytes on the
8-bit path, at float coordinates on the deep path (HDR wraps in
normalize → LUT → restore). Renders that use the kind need the tables
loaded; they refuse loudly instead of approximating.

### Editable text (additive, any version)

An image layer may carry `text`: `{ content, font (CSS family), size (px,
1..1000), color [r,g,b], align (left|center|right), boxW?, boxH?,
lineHeight?, letterSpacing?, direction?, bold?, italic?, path?, runs?,
originX?, originY? }`. `direction: "vertical"` is 直排 — columns of upright
glyphs flowing top-to-bottom, columns right-to-left (leading = column
pitch). `bold`/`italic` are faux styles (canvas font shorthand; PSD exports
fauxBold/fauxItalic). `path` is text-on-path: a doc-space polyline the
glyphs center on, each rotated to the local tangent (PS 路径文字); when
present it governs layout — align/box/leading are ignored.
The pixels are a rasterization of the spec — editing re-rasterizes (the
editor's type tool writes both). `boxW` is the paragraph box width (the
type tool's drag — 段落文字); text wraps greedily at `boxW`, or at the
canvas edge when omitted (point text). `lineHeight` is the line-spacing
ratio ×size (0.1..10, default 1.25 — PS leading); `letterSpacing` is extra
px between glyphs (−100..500, PS tracking; both validated). Alignment
places each wrapped line inside the wrap box. `runs` is an array of styled
segments `{ text, color?, font?, size? }` whose concatenation must equal
`content` (validated); omitted fields inherit the spec level. The editor
edits runs at line granularity (per-line color dialog); the format itself
accepts any segmentation, so agents can write arbitrary styled text via
ops/JSON. Readers without run support degrade to the spec-level style.
`originX/Y` record where the block starts so re-editing re-rasterizes at
the same spot.

### Editable shapes (additive; `subpaths` requires version 10)

An image layer may carry `shape`: `{ kind: "rect" | "roundrect" |
"ellipse" | "line" | "path", x0, y0, x1, y1 (layer-LOCAL px), color [r,g,b],
radius? (roundrect), smooth? (roundrect), points? (path), subpaths? (path, v10) }`.
Like text, the
pixels are a rasterization of the spec — the shape tool writes both, and
re-editing (color / size / corner radius / corner smoothing) re-rasterizes
through the same geometry code. Rasters are anti-aliased: a pixel takes the
share of the shape's coverage measured on a sub-pixel grid (8 × 8 on rasters
up to 256² pixels, 4 × 4 to 2048², 2 × 2 to 4096²; the one centre sample
beyond), so curves are smooth where they curve and an edge that falls on a
pixel boundary stays crisp. `smooth: true` draws Figma-style 60% smoothed
corners (cubic–arc–cubic construction; the transition spans 1.6× the radius
along each edge); nil/false keeps ordinary circular corners. `line` endpoints
are the local segment; the stroke width is `lineWidth` (1..5000, default 2), patterned by `lineStyle` (solid | dashed | dotted) and ended by `lineCap` (butt | round | square; dotted forces round). `path` is the pen tool's
output: `points` is a closed polygon of ≥ 3 layer-local anchors
(x0..y1 mirror the flattened bbox), filled with the even–odd rule after
flattening. Each anchor `{ x, y, h1?, h2? }` may carry cubic handles in the
same space — `h2` steers toward the next anchor, `h1` arrives from the
previous; absent = straight segment (corner). Readers that only know the
four rect-family kinds reject a `path` shape.

`stroke` is PS's 图层 › 描边: `{ width 1..500
layer-local px, color [r,g,b], align: "center" | "inside" | "outside"
(default center), style: "solid" | "dashed" | "dotted" (default solid) }`.
On a `path` (v10) it is a distance band around the flattened boundary (round
joins by the distance metric; the dash phase restarts per subpath, PS's
pattern: dashed 3w/2w, dotted 0.5w disc/2w). Inside recolours the fill's rim,
outside/center extend coverage past the boundary; the stroke colour wins
where they overlap. On a `rect`, `roundrect` or `ellipse` it is an inside
stroke, drawn as Compositor's is: `width` wide inward from the shape's own
edge — the band round the outline is twice the width and its inner half is
the stroke, clipped to the fill — so the layer's box never grows, a width
past half the shorter side is capped there (the two sides meet in the
middle), `align` is ignored, and the anti-aliased rim is the stroke alone. A
`line` ignores `stroke`: it is one already.

`alignEdges?: boolean` (additive) is Align Edges: rendered, the box the shape
paints — the fill's, or the stroke's outer edge where the stroke leaves the
fill — is fitted to whole layer pixels: left and top to the nearer pixel (a
half rounds up), the width and height likewise, by translating and scaling
the whole geometry into that box. The stroke keeps its width, curves stay
curves, and a side under half a pixel keeps its size. The stored geometry is
never changed, and a layer without the flag renders as it always did; the
editor's shape tools and pen set it from the options bar's 对齐边缘.

`subpaths` (v10) is the multi-subpath form and Photoshop's path boolean
workflow: `[{ op, points }, …]`, each `op` one of `combine | subtract |
intersect | exclude` — the subpath composes with the area before it at fill
time (union / punch-out / keep-overlap / xor). **The first subpath always
combines** (Photoshop's own rule: a lone "subtract" shape still draws). When
`subpaths` is present it is the geometry of record (rendering and anchor
editing both read it); `points` stays valid as the single-subpath shorthand
older files and simple pen paths use. Writers bump the manifest to 10 the
moment a layer carries `subpaths` (or the document carries `paths`).

### Document paths (v10) — the 路径 panel

An optional top-level `paths` array: `{ id, name, subpaths }` — named
document-level paths in DOC px, independent of any layer (`subpaths` has the
same shape/op semantics as above; `id`s unique among paths, `name` 1..80
chars). At most 1000 entries. Paths render nothing by themselves; they are
geometry for 载入选区 (path → selection), the pen's stroke-path and
agent-side operations.

### Smart-object warps (baked on import)

A placed smart object whose placed-layer descriptor carries a custom
warp (`warpStyle = warpCustom` + the 4×4 `meshPoints` envelope — the
Cylinder/custom-warp family) imports with the warp **baked into the
layer's pixels**: the layer image is the warped result at its DOC-px
bounds and the transform is that rect. The surface is the Coons patch
over the four boundary cubic Beziers of the mesh (inverse-mapped per
destination pixel through a 32×32 subdivided grid). ag-psd drops the
layers of such files entirely, so the import rides the raw record walk
(`readPsdPlanes`) — the same records feed the `smartSource` chain. The
bake is verified against Photoshop's own composite (the flat fields
match exactly; the deltas concentrate at the sharp warped edges — a
different resampler's signature).

### Spot channels (additive, any version)

An optional top-level `spotChannels` array: `{ name, file, color? }` — the
ink channels carried out of a PSD/TIFF import (Photoshop's spot inks). Each
`file` is a project-relative opaque 8-bit PNG with the channel's gray in
RGB (`images/spot-N.png`, white = full ink; the gray IS the ink density);
`name` is the channel's name in the source file. `color: [r,g,b]` is the
ink's display color — the composite render OVERPRINTS `color × density`
over the flattened result (PS's spot preview; PSD imports default to black
until a color is set). A colorless spot is preserved data only. Density 1
paints the full ink, 0 leaves the composite untouched. The loader jails `file` like every images/ path.

### Guides (additive, any version)

An optional top-level `guides` array: `{ id, axis: "horizontal" | "vertical",
position }` — at most 1000, positions within ±1,000,000 document pixels.
Guides are alignment aids only; they never affect rendering. A doc path's
subpaths carry ≥ 2 anchors each (T16: vector strokes — a PowerStroke ribbon
or an erase split legitimately has two; fills still skip <3 at rasterization).

### Perspective assistant (additive, any version)

An optional top-level `perspective`: `{ mode: "one" | "two" | "three",
horizon, vanishingPoints }` — the 透视助手 painting aid (T13). `horizon` is
the eye level y in document pixels; `vanishingPoints` holds exactly 1, 2 or
3 points (mode-dependent) within ±1e6, the third allowed off the horizon
(zenith/nadir). Like guides it never affects rendering: the editor draws
rays as an overlay and — with 透视吸附 on — projects brush strokes onto the
nearest vanishing-point ray at CAPTURE time, so recorded strokes replay
exactly. Set through `setPerspective { perspective | null }` (full-block
replace, null strips).

### Version 2 — groups, clipping, effects

All v2 fields are optional; omitting them keeps a document v1-compatible in
spirit, but the manifest version must be `2` when any is present (v1 files
carrying v2 fields are rejected).

- **Groups.** A layer with `isGroup: true` carries no `imageFile`/`adjustment`.
  Children reference the group via `parentId`; they render in array order and
  **the group is pass-through** — its `opacity` multiplies into every
  descendant's own opacity, and children blend against the backdrop below the
  group (no isolation scratch). Cycles and unknown parents are rejected, so
  `removeLayer` of a group takes every descendant with it, at any depth (until
  2026-12-09 it left them on a parent that was gone).
- **Clipping masks.** `clipTo: "<layerId>"` multiplies the layer's alpha by the
  referenced non-group layer's coverage (its pixels, transform, raster mask and
  own clip chain — its opacity too — regardless of visibility). Self-links,
  cycles and chains beyond 256 hops are rejected. A clip holds by id wherever
  the layers sit. `removeLayer` and `reorderLayer` settle what they change,
  and nothing else: a layer dropped inside a stack (right above its base, or
  between two of its layers) joins it; a clip whose base was taken, or that
  held before the op and no longer does, is released; a chain inside one
  stack survives; a clip that was already off its base is left as written.
  PSD import additionally
  writes `clipFold: true` on a plain image child (no effects, no masks, no
  blend): the child renders folded into its base's source — composited over
  the base in premultiplied space with only the fold's straight color
  adopted at the base's own alpha, the child's ink replacing the base color
  inside it and the child's opacity consumed by the fold — instead of
  painting as a layer of its own over the base's under-effects. A
  hand-written manifest may set the flag the same way (both engines fold
  it identically; anything failing the plain-image shape keeps the
  alpha-multiply path).
- **Layer effects.** `effects` holds independent `stroke` (size 0..500, color,
  opacity, `inside`, optional `position: "inside" | "center" | "outside"` —
  PS stroke alignment; optional `union`, written by PSD import: the stroke's
  outside band shares the layer's anti-aliased boundary pixel by union —
  applied at `clip(t/(1−a))` beneath, band + glyph fill the pixel exactly —
  where plain-under leaves a backdrop term in the fringe; optional
  `gradient: { angle, stops: [{pos, color}] }`, written by PSD import for
  gradient-fill strokes — the ring paints the layer-bounds gradient
  (gradientOverlay's axis) instead of the solid color; `reverse` bakes into
  the stop order), `shadow` / `innerShadow` (angle, distance, blur, color,
  opacity — PS occlusion convention: the shadow paints the alpha complement
  within the layer's own padded raster, so a NOTCHED silhouette's holes
  read shadow rather than the page field; flat notched modules (coupon
  tickets) ship unshadowed or split the notch onto a separate layer), `colorOverlay` (color, opacity), `gradientOverlay` (angle,
  `stops: [{pos 0..1, color, a?}]` ascending, ≥2 stops — gradient-map's
  convention; `a` (v11) is the per-stop opacity 0..1, PS's gradient
  opacityStops, default 1 — the ramp interpolates linearly and scales the
  gradient's alpha along its axis), `patternOverlay` (`patternFile` — a project-relative PNG under
  the path jail, tiled in document space at `scale` 1..1000% of its native
  pixel size, `opacity`, optional `blend` (v6 — Photoshop's blend for
  the tile, default source-over); the tile fills the layer's coverage), `satin`
  (color, opacity, angle, distance, blur; optional `contour` — a 0..255
  `{x,y}` curve read from its far end —, `invert`, `blend`), `bevelEmboss`
  (`style: "outer" | "inner" | "emboss" | "pillow" | "stroke"`, size, depth
  0..1000, angle, `altitude`, `technique: "smooth" | "chiselHard" |
  "chiselSoft"`, `direction`, `soften`, `contour` — the Contour element's
  curve, applied to the height profile —, `contourRange` 0.01..1 (optional,
  PS default 0.5 — the contour's input window on the height: 0.5 reads
  `2h−1`, 1.0 reads `h`), `glossContour` — the Shading
  section's curve —, highlightColor, shadowColor, opacity) and `outerGlow` /
  `innerGlow` (size 0..500, color, opacity; optional `technique: "softer" |
  "precise"`, `spread`, `range` 0.01..1 with PS's default 0.5, `contour`,
  `gradient.stops` — the glow's colour runs along its strength, first stop
  hugging the edge —, `blend`; inner glows add `source: "edge" | "center"`)
  records; each accepts `enabled: false` which hides it while keeping its
  parameters. Effects render during compositing and are identical across
  targets: under-effects (shadow, outer glow, outer stroke, the outside half
  of emboss pairs) blend against the document backdrop with their own modes —
  a screen glow lightens whatever sits below the layer.

### Version 3 — folder masks

A group may carry the same `mask` record as an image layer. The manifest
version must be `3` when any group has a mask (a `2` file with a group mask is
rejected loudly, so v2 readers never misrender one; `compo apply`'s `setMask`
and the editor's mask painting bump the version automatically).

- **Folder masks are document-space**: the mask PNG stretches to the canvas
  (like adjustment-layer masks), not to any child's transform. White reveals,
  black hides — the mask's luma plane scales the group subtree's alpha with
  exact ImageData math, so masked groups stay bit-identical across targets,
  soft edges included.
- **Rendering.** A masked group isolates: the subtree renders to a scratch
  surface (each child at its own opacity), the mask scales that surface's
  alpha, then the group's `opacity` applies to the whole. An unmasked group
  remains pass-through — a 100% group is still bit-identical to the same
  layers ungrouped.

Adjustments remap color only — **alpha is never touched**. With
`opacity < 1` the result mixes with the source:
`out = src + (adjusted − src) · strength`.

**Color space.** sRGB throughout, straight (non-premultiplied) RGBA8 — or,
when the document carries deep pixels (below), float planes where the same
sRGB encoding simply continues past 1.0 (extended sRGB, HDR highlights).

### Version 4 — live masks

A layer may carry `maskSourceId`: the id of another image layer whose pixels
gate this layer's alpha, live. The manifest version must be `4` when any
layer carries it (`compo apply`'s `setMaskSource` and the editor's palette
command bump the version automatically; a `3` file with a live mask is
rejected loudly).

- **Semantics.** The source layer renders into document space (its own
  transform, raster mask and live-mask chain included — the loader keeps the
  chain a DAG, rejecting cycles and chains beyond 256 hops), and its
  premultiplied luma (white = reveal, transparent = hide) scales the target
  layer's alpha with the same exact ImageData math as raster masks. The gate
  re-evaluates on every compose, so editing, moving or re-masking the source
  flows through immediately. Not valid on group layers; the source must be a
  pixel layer (not an adjustment).
- **Op surface.** `{ op: "setMaskSource", id, sourceLayerId: "…" | null }`
  links or clears; unknown sources, self-references and cycles throw, and the
  batch stays atomic.

### Version 5 — deep color (16-bit / HDR pixels)

The PNG's own bit depth (or the `.exr` / `.hdr` extension) says which kind of
layer it is — no manifest field changes. Deep files require `version: 5`; ops
that bring deep pixels in bump the version automatically, and a v4 document
referencing one is rejected loudly (a v4 reader would silently drop it to 8
bits).

- **16-bit PNG** (`images/<id>.png`, RGBA16): a deep layer. sRGB-encoded,
  values 0..65535 per sample.
- **EXR** (`images/<id>.exr`): an HDR layer. Linear-light half-float RGBA
  (EXR's own convention); the loader encodes to extended sRGB for the float
  pipeline, so values above 1.0 survive as HDR highlights.
- **Radiance HDR** (`images/<id>.hdr`): an HDR layer, 32-bit RLE RGBE.
  Linear-light shared-exponent mantissas; the loader converts exactly like
  EXR. Both legacy flat scanlines and the standard RLE layout decode; files
  written here always use RLE.
- **Camera RAW imports develop at 16 bits** (LibRaw `-4`) — the latitude
  stays for later Levels/Curves/Camera Raw instead of baking 8-bit banding
  in at import. HEIF stays 8-bit.
- **Masks are always 8-bit grayscale PNG**, deep or not.

**Rendering.** A document with any deep layer composites through the shared
float pipeline (pure TypeScript, identical in Node and the editor): the same
tree walk as 8-bit documents (groups, clipping, live masks, effects), with
all 24 blend modes per-pixel in float and Catmull-Rom resampling for
transforms. Adjustment layers over deep data:

- run at ~16-bit precision through the probe trick — the 8-bit kernel is
  evaluated on shifted probes (a dithered base plus steps 0/1/2/4) and the
  result reconstructed by line fit, with a bend fallback where the op is not
  straight (steep curves);
- the runsAtSixteenBits class runs float-direct, skipping the probe
  round-trip entirely: the spatial kernels that are naturally float —
  gaussian/motion blur, sharpen, progressive blur — evaluate straight on
  the premultiplied float plane (sharpen's RGB clamps to the pixel's
  alpha, the premultiplied invariant); so do the point kinds' closed
  forms, the four R7 colour kernels, color-balance's folded per-channel
  Levels, gradient-map's ramp sampled at float luma (no 256-level round),
  vibrance's linear-light shape, the pointwise remainder (vignette,
  lens-vignette — a correction, unclipped like exposure — defringe, dither,
  scanlines, tonal-contrast), the generators (bloom's bright-pass + float
  box blur + screen, denoise's 3×3 median on the plane, halftone's cell
  marks, grain and add-noise with their seed-deterministic mulberry32
  sequence), the geometry resamplers (lens-correction's bilinear remap,
  chromatic-aberration's radial shift), denoise-nlm's machinery at float,
  rgb-split's spectral march (the plane's own premultiplied values are its
  samples), channel-mixer at the 32-bit domain (percent-of-linear rows,
  const/200, unclipped), and camera-raw's measured-table LUT at float
  coordinates — **every adjustment kind now evaluates float-direct on the
  deep walk**;
- `exposure` is exact on HDR: linear-light · 2^stops through the mirrored
  extended-sRGB curve, so highlights above white scale in proportion and are
  never clipped to it;
- other tonal ops on HDR planes run normalize → op → restore (per-pixel
  brightest-channel scale), preserving >1 ratios through 0..1-bound kernels;
- layer effects render on the dithered 8-bit copy and come back as float
  (effects pass through 8 bits on the way).

**Output.** 8-bit output (default render, JPEG/PDF) lands through a
deterministic triangular-noise dither — a deep band quantizes onto scattered
single-step values instead of visible steps. Tones already on an 8-bit level
(8-bit content promoted into a deep document) skip the noise and stay
byte-exact. `compo render --depth 16` writes a 16-bit PNG (HDR clips to
white); `--exr` writes linear half-float EXR and `--hdr` Radiance RGBE, both
with HDR preserved; the editor's export dialog offers all three on deep
documents. `compo probe --deep` / MCP `compo_probe { deep: true }` read the
float composite directly — 0..1 values with HDR above 1, five-decimal
precision.

### Version 7 — frame animation (GIF timelines)

An image layer may carry `animation` — a frame timeline. Every frame is a
full-canvas PNG in `images/` (the GIF decoder composites deltas at import, so
frames are independent), and the layer's `imageFile` mirrors
`frames[0].file`: a reader without animation support renders the still first
frame, and plain renders (CLI, probe, MCP) stay deterministic at frame 0.

```json
{
  "id": "bounce", "kind": "image", "imageFile": "images/bounce.f0.png",
  "animation": {
    "frames": [
      { "file": "images/bounce.f0.png", "delayMs": 100 },
      { "file": "images/bounce.f1.png", "delayMs": 200 }
    ],
    "loopCount": 0
  }
}
```

- **Validation.** Animation requires `version: 7`; frames hold 1..1024
  entries, each an `images/*.png` path with an integer `delayMs` in
  [20, 655350] (GIF stores centiseconds); `loopCount` is 0 (forever,
  NETSCAPE semantics) .. 65535; `imageFile` must equal `frames[0].file`.
  Frame files may repeat (duplicated frames share one PNG).
- **Import.** `addLayer { imageSource: "…​.gif" }` decodes the GIF
  (hand-rolled dual-target codec — LZW, interlace, local color tables,
  transparency, disposal 0-3, NETSCAPE loop), writes every frame as
  `images/<id>.f<k>.png` and sets the animation block; single-frame GIFs
  import as plain layers. Import refuses beyond 1024 frames or ~1 GiB of
  frame pixels.
- **Op surface.** `{ op: "setLayerAnimation", id, animation | null }` is the
  edit primitive — full-block replace, so retime / delete / duplicate are
  array edits computed by the caller; the op re-syncs `imageFile` to the new
  first frame and bumps the manifest to v7. `updateLayer` patches never
  touch `animation` (the mirror invariant lives in the dedicated op).
- **Editor.** The timeline strip shows the active animated layer: play/pause
  (one clock drives every animated layer on its own schedule), per-frame
  delay, duplicate/delete frame. Export → GIF animates the topmost visible
  animated layer (other animated layers hold their playhead); the encoder is
  shared with `compo render -o out.gif` (median-cut palette, per-frame
  delays, loop kept).
- **Playback is not in the manifest.** The editor keeps a transient playhead
  per layer; renders pick frames through a compositor hook. Deep documents
  (v5 pixels) refuse GIF export until converted to 8 bits.

### The document timeline (v12) — animation as a function of t

The Genesis track's 时间维 (docs/genesis.md, gap 2): instead of frame-as-asset
(v7's per-frame PNGs), the document carries `timeline` and its image layers
carry `keyframes` — the animation is EVALUATED per frame from structure, so
frames are deterministic, edit-one-parameter re-renders with zero drift.

```json
"timeline": { "fps": 12, "frameCount": 48, "loopCount": 0 }
```

- **Frames.** frame k of `frameCount` is `t = k/(frameCount−1)` (a
  single-frame timeline sits at t=0). Frame delay is `round(1000/fps)` ms
  (GIF bounds 20..655350 clamped); `loopCount` follows the NETSCAPE
  semantics (0 = forever). Writers bump the manifest to v12 on first use.
- **Keyframes.** Per image layer, `keyframes` is a strictly-ascending list
  of `{ t: 0..1, x?, y?, width?, height?, rotation?, opacity?, easing?,
  along? }`. A property animates between the keyframes that DEFINE it
  (carry-forward inside the list; properties no keyframe defines keep the
  layer's manifest values). Before the first / after the last keyframe the
  pose clamps to that endpoint's defined values.
- **Easing** shapes the segment ARRIVING at a keyframe (default linear):
  `linear` u; `hold` 0 (jump at arrival); `easeIn` u³; `easeOut` 1−(1−u)³;
  `easeInOut` `u<0.5 ? 4u³ : 1−(−2u+2)³/2` — IEEE f64 arithmetic only, so
  both engines evaluate bit-identically (the parity gate is
  `scripts/timeline-parity.mjs`: 5 frames, 0 delta, TS vs Rust).
- **`along`** travels a saved doc path (v10 `paths`): the layer's (x,y) is
  sampled along the path at the eased segment position (path-u = the
  keyframe's own t), overriding x/y keyframe props. Every `along` on a
  layer must name the same path; `deletePath` refuses while a keyframe
  list rides it. Sampling is the shared flatten (tol 0.25, closed loops)
  + cumulative f64 length + linear scan — identical both engines.
- **Integer landing.** Posed x/y/width/height land on integer pixels
  (`Math.round`; rotation/opacity stay float) — the native render's
  integer-offset contract (subpixel placement is the recorded resampling
  frontier).
- **v7 interop.** Layers with frame-swap `animation` ride the timeline
  linearly: pick = `min(len−1, round(t·(len−1)))`. A timeline needs no v7
  layers; v7 GIF export still works without a timeline (topmost animated
  layer drives).
- **Exports.** `compo render -o out.gif` renders the timeline to GIF;
  `compo render -o out.apng` renders full-color RGBA APNG (hand-rolled
  container: acTL + fcTL/fdAT, source blend, ms delays — the TS encoder is
  authoritative; the native APNG encoder rides a later increment).
  `compo render -o out.png --frame k` poses frame k for stills (stills
  without the flag pose frame 0 — the v7 determinism convention). Deep
  documents refuse the timeline at render time.
- **Op surface.** `{ op: "setTimeline", timeline | null }` (doc-level,
  full-block replace) and `{ op: "setKeyframes", id, keyframes | null }`
  (per layer, full-block replace; requires `doc.timeline`); both bump to
  v12 on first use.

### Swatches (v12) — the color system as data

`doc.swatches` is a list of named palettes: `{ name: 1..80 chars, colors:
["#rgb" | "#rrggbb", ...] }` (unique names, ≤256 swatches, ≤64 colors
each). It carries the project's color system inside the manifest so a
batch of layers can be (re)stamped consistently:

- **Op surface.** `{ op: "setSwatches", swatches | null }` (full-block
  replace) and `{ op: "paletteApply", id, swatch, index,
  target: "fill" | "stroke" | "text" }` — the target stamps the color onto
  the layer's `shape.color` / `shape.stroke.color` / `text.color`
  (`#rgb` expands; a copy, not a live reference — re-stamp after palette
  edits). Both ops bump to v12 on first use; the loader validates the
  shape of `doc.swatches` the same way.
- **Layout affordances** (same Genesis increment): `{ op: "alignLayers",
  ids, to: "canvas" | "group", edge: "left" | "hcenter" | "right" | "top" |
  "vcenter" | "bottom" }` moves transform frames to canvas or group-union
  edges/centers, and `{ op: "distributeLayers", ids, axis: "x" | "y" }`
  spaces ≥3 layers' centers evenly between the extremes (extremes hold
  still). Bounds come from the transform frame (PNG-header natural sizes
  when the transform doesn't override — the header is read identically
  both engines); x/y land on integers. Geometry only — rotation/blend
  untouched.

### CMYK (print)

Documents stay RGB; printing happens through an ICC output profile at export
or probe time — the profile is never part of the manifest. `compo cmyk list`
shows the CMYK output profiles on the machine (Windows ships SWOP —
RSWOP.icm — in System32/spool/drivers/color on every install; more folders
via `COMPO_CMYK_PROFILES`, `;`-separated). The engine reads ICC profiles
itself — v2 lut16Type (`mft2`) and v4 `mAB `/`mBA ` pipelines (curve,
parametric, gamma and table curves, matrix, multilinear CLUT) — no OS color
service, no downloads. Conversion is media-relative colorimetric (Photoshop's
default): the PCS white scales onto the profile's paper white on the way in,
and back on the way out (so paper shows as screen white in proofs).

- `compo render <dir> --cmyk [profile]` — flattened over paper white, then
  separated to ink percentages and written as an uncompressed CMYK8 TIFF;
- `compo render <dir> --cmyk-jpeg [profile] [--quality 1-100]` — the same
  inks as an Adobe CMYK JPEG (APP14, transform 0; components inverted, 255
  = no ink — the shape Photoshop/InDesign and every PDF reader take);
- `compo render <dir> --pdf-cmyk [profile]` — a one-page print PDF holding
  that JPEG as a DCTDecode DeviceCMYK image;
- `compo probe <dir> --at x,y --cmyk [profile]` — each point additionally
  reports `{c, m, y, k}` ink percentages;
- MCP `compo_render { format: "cmyk" | "cmyk-jpeg" | "pdf" | "pdf-cmyk",
  cmykProfile?, quality? }`;
- the editor's export dialog offers the same CMYK TIFF/JPEG/PDF through
  the installed profile of your choice, and its CMYK panel (校样颜色 /
  溢色警告) soft-proofs the canvas live over the 33³ lattice: proof /
  gamut-warning / marked, out-of-gamut = the roundtrip moves a channel more
  than 10 grays (the reference's rule). Proofing is display-only — the
  document's pixels never change.

### Limits

| limit | value |
|---|---|
| canvas side | 30,000 px |
| canvas surface | RAM-scaled: 200 MP floor, 800 MP ceiling (half of installed memory at ~20 bytes/pixel working set) |
| layers | 10,000 |
| manifest size | 4 MiB |
| curve points | 32 |


## Packed projects (.compozst)

The open folder is the project format; a pack is a transfer/storage shell
around it. `compo pack <dir> [-o out.compozst]` (or `compo_pack` over MCP)
writes one zstd artifact; `compo unpack <archive> <dir>` (`compo_unpack`)
recreates the folder byte-exact. Container: one zstd frame over
`"COMPO-PACKED 1
"` + u32LE header length + header JSON
(`{ format: "compo-packed", version: 1, entries: [{ path, size }] }`) + the
raw file blobs in entry order — every regular file under the folder,
project-relative, forward-slashed. Unpack enforces the loader's path jail
(no `..`, no absolute paths, no backslash escapes).

## Safety model

- **Validate before anything.** Loaders reject invalid structure, out-of-range
  values, missing assets, absolute paths, and `..` traversal — with *every*
  issue in one list, not the first.
- **Atomic writes.** Mutation goes through ops (`compo apply` / MCP
  `compo_apply`): ops apply to an in-memory copy, the result is fully
  re-validated, then `manifest.json` is replaced via tmp + rename. A failed
  batch never writes `manifest.json` (pixel files it copied or synthesized
  before validation failed may linger unreferenced — they mean nothing until
  a layer points at them).
- **Path jail.** All file references are project-relative and resolved against
  the project root; nothing escapes it.

### Solid layers (v25) and tone bands

A flat colour with a mask used to be a full-size PNG. It is now a number:

```jsonc
{
  "id": "skin", "kind": "solid",              // v25: no imageFile
  "solid": { "color": [204, 172, 153] },      // 0..255 RGB, opaque
  "transform": { "x": 0, "y": 0, "width": 512, "height": 512 },   // optional: default = the whole canvas
  "mask": { "file": "images/skin.mask.png", "enabled": true, "linked": true }
}
```

The solid fills its transform rectangle — rotated, flipped and placed like
an image layer's; the default rectangle is the canvas — and takes a mask, a
clip (as the clipped layer and as the clip base), `opacity`, `fillOpacity`,
a blend mode and layer effects like any pixel layer. A PSD export writes it
as the pixels it stands for. Changing it is one number: `updateLayer { id,
patch: { solid: { color: [r, g, b] } } }`. A document that holds one is
version 25 — an older reader rejects it loudly rather than drop the layer.

`toneBands` measures a region's tones and writes them as solids. Every layer
it makes carries a **recipe**: how it was made, so it can be made again.

```jsonc
"recipe": { "op": "toneBands", "part": "tone 3", "by": "agent", "at": 1764100000000,
            "params": { "source": "photo-base", "levels": [16, 28, 44, 124], "blur": 4,
                        "curve": [{ "level": 16, "color": [23, 15, 12] }, /* … */] } }
```

`recipe` is additive (any version — the render never reads it): `op` names
the operation, `part` which piece of its output this layer is, `params` its
inputs, `seed` when it is deterministic, `by` / `at` who ran it and when. A
layer without one was made by hand, or by an operation that left no record.
The editor's 图层 › 纯色…, 色调分带… and 顺着场铺笔触… write the same records,
with `by: "owner"`.

### Strokes from a direction field

`fieldStrokes` plans brush strokes along a direction field MEASURED on the
picture and writes them as one new image layer above `source` (or `above`).
The field is the structure tensor of the source's luma, averaged over a box
of `radius`, taken on the region's own pixels only (`mask`, as for
`toneBands`; absent = the source's opaque pixels when it has transparent
ones, else the whole canvas) — so a hard edge just outside a cut-out does
not steer the strokes near its edge. Seeds fall on a jittered, half-offset
grid `spacing` px apart; each is followed along the flow both ways for its
`length`, and stops where it leaves the region or the field's trust drops
below `minCoherence`. A stroke takes the palette colour nearest the mean
luma along its own path: the palette is measured off `palette.from` (default
the source) the way `toneBands` measures a curve (`bands` stops, or
`levels`, through a low-pass of `palette.blur` — 1 px, where tone bands take
4: a plate wants a calm field, a strand wants its own light), or given as
`palette.colors`. One `seed` plans the same strokes every time.

Two ways to write the plan:

- **Strokes as data (the default).** The plan lands as the layer's `strokes`
  (format v13) and is replayed through the native paint engine — a stroke at
  a time, so it wants the engine built and it is slow in the thousands; over
  10,000 records the op is refused and names `bake`.
- **`bake: true`.** The plan is rasterized in-process by the shared brush
  engine and the layer carries a `recipe` instead of records: no cap (about
  18,500 strokes bake in 2.3 s on 408×408). The recipe holds every parameter
  as it was resolved, how the palette was asked for and the stops it
  measured, and the seed.

```jsonc
"recipe": { "op": "fieldStrokes", "by": "agent", "at": 1764400000000, "seed": 7,
            "params": { "source": "photo-base", "radius": 6, "spacing": 4, /* … every parameter … */,
                        "palette": { "bands": 5, "stops": [{ "level": 60, "color": [61, 57, 54] }, /* … */] } } }
```

The two modes are not pixel-identical: a record narrows where its pressure
falls, a baked stroke thins. The editor's 图层 › 顺着场铺笔触… writes the
bake (`by: "owner"`) after showing the plan at 100%; on an opaque source it
  writes the same pixels the op's `bake` does. A soft-edged cut-out is decoded
  a hair differently by each rasterizer, so strokes inside its soft edge may
  differ between the two.

### What made a layer: recipes on every baking op

A recipe says what made a layer's pixels, so it can be made again. Three
kinds of op write one:

- **Ops that measure and write layers of their own** — `toneBands`,
  `fieldStrokes` — record their resolved parameters, their seed, and what
  they measured (the curve, the palette's stops).
- **Every op that makes a layer's pixels from its parameters alone** is
  stamped with the op as it was given: `replaceImage`, `importImage`,
  `setStrokes`, `setLayerAnimation`, `warp`, `contentAwareScale`,
  `contentAwareMove`, `puppetWarp`, `frequencySeparate`, `cleanMatte`,
  `softenBoundary`, `applyLensProfile`, `applyImage`, `calculations`,
  `faceRender`, `faceOutline`. A later such op on the same layer replaces
  the recipe: it is what made the layer now. Not stamped: the brush-type ops
  (a stroke adds to a layer), `paintProcedural` (it lands inside the layer's
  existing alpha unless told otherwise), `faceDetail` (named regions).
- **The editor's dialogs** — 色调分带…, 顺着场铺笔触… — with `by: "owner"`.

`compo recipe <dir> <layer>` and `compo_recipe` read one back as `rerun`:
the batch that makes the layer again. It carries the recorded parameters
and the recipe's seed, under a **new id** (`<layer>-again`), and leaves out
what the recipe kept only as a record — the curve a `toneBands` measured,
the stops a `fieldStrokes` palette measured; the op measures them again.
Re-running is exact for an op that reads other layers or files. For an op
that transforms a layer's own pixels the recipe names the transform and its
parameters; the input is the project's earlier state — so the batch goes to
a new id, or to a copy of the layer as it was. Both engines stamp them: a
baking op through `compo-rs apply` leaves the same recipe, and `compo-rs
recipe` reads one back the same (`scripts/rust-ops-parity.mjs`,
`scripts/rust-hygiene-parity.mjs`).

**Re-run in place (v26).** Six of the stamped ops are raster transforms —
the op reads the layer's own raster and writes that same layer: `warp`,
`contentAwareScale`, `contentAwareMove`, `puppetWarp`, `cleanMatte`,
`applyLensProfile`. Their recipe also records what the op read, as `input`:
`{ file, stamp, transform? }` — the layer's file as it read it, by
`size:mtimeMs`, and the layer's placement at the time. That is what lets
配方… re-run the recipe *in place*. The editor finds a file that still
answers to that stamp — the file itself, when the op wrote a new one and
left it where it was (warp and the two content-aware ops), or a snapshot's
kept copy, when the op rewrote its own file (the other three) — and runs
the op's own pixel step over it (`src/raster-transforms.ts`: one step for
the op channel and the editor) with the parameters as the dialog shows
them, editable. It writes the layer and keeps one history entry; the recipe
becomes the owner's, with the edited parameters and the same `input`, so
it can be re-run again. With the parameters as they were, the layer comes
back pixel for pixel. A recipe written before v26 has no `input` and
cannot; the dialog says so. A file a recipe names as its input is a
referenced file — the hygiene does not list it. The Rust `apply` stamps
`input` for the ops it carries among the six.

In the editor a layer with a recipe has 配方… in its context menu: the
record, 复制为 op, for the two dialogs 重新打开… — the dialog again, set
from the recipe, writing a new layer — and for a raster transform's recipe
an editable parameter block and 就地重跑 (above).

### Project hygiene and history snapshots

**Hygiene.** `compo prune <dir> [--delete] [--json]` and `compo_prune` list
the files under `images/` that no manifest field names — layer pixels,
masks (disabled ones too), pattern tiles, smart-object originals, animation
frames, spot channels, the revisions' overlays and the files recipes say they
read are the named ones —
largest first. The listing is the command: a file the manifest does not
name may be an input another stage reads as a file (the portrait's folder
held nine leftovers and three such inputs). `--delete` / `delete: true`
removes what was listed and nothing else — only inside `images/`, all or
nothing, and never the manifest. Run it when no batch is in flight: a batch
writes its files before its manifest lands. The editor's 文件 › 项目卫生…
is the same listing against the document in memory, with a button for the
ticked files. `compo-rs prune` answers the same, and a deleted file is kept
first for a snapshot whose manifest still names it.

**Snapshots.** The editor's history dialog (设置 › 历史记录…) keeps named
snapshots of the whole project in `snapshots/`:

```jsonc
snapshots/<id>/manifest.json    // the document at that moment
snapshots/<id>/snapshot.json    // { id, name, at, label?, files: { "images/a.png": "size:mtimeMs" | "missing" }, kept: [...], lost: [...] }
snapshots/<id>/files/<rel>      // a file's OLD bytes — only once something is about to replace it
```

Taking one copies nothing but two small texts. Every project write passes
a guard first — in the editor, in the op channel and in `compo-rs apply` —
and a snapshot whose manifest names the file keeps the bytes on disk —
**only if they still match its stamp**. The decision is one, in the shared
core (`planKeep`, `judgeKeep`, `markKept` in `src/hygiene.ts`), and each
hand reads the records again before it decides, so neither overwrites what
the other kept. A file rewritten by something that is neither — a script,
another tool — no longer matches: there is nothing of the snapshot's left,
the file is recorded as `lost`, and a restore that reaches it says so and
leaves the file alone. A stamp is a size and a millisecond: the shell
reports a file's time in whole milliseconds and Node in fractional ones, and
the same millisecond is the same state — the shell's whole millisecond covers
a reading inside it, and a reading the double has carried into the next whole
millisecond with it (a time in the last tenth of one). 回到 puts the kept copies back, checks the rest against their
stamps, writes the manifest, and reopens the project — the undo stack
starts again at the snapshot, and the state being left is kept as a
snapshot of its own (`回到「…」之前`), so nothing is lost. `compo snapshots
<dir>` lists them for the agent, newest first; the editor restores. The
folder is the project's to keep in version control or not; the hygiene
command never touches it.

### The painted portrait: photo → painted portrait

`compo painted-portrait <dir> [params.json]` and `compo_painted_portrait`
paint a portrait from a photo as **one op batch** — what the replication
line did by hand over eleven days (`demo/paint/`, `demo/portrait.compo`),
as ops, every layer with its recipe:

| op | makes |
|---|---|
| `faceParse` | the semantic regions of the photo — run when the photo carries none, or whenever `parseRect` is given |
| `portraitTone` | the three painting regions (skin, hair, cloth), each one's base and tone layers |
| `portraitGlaze` ×1–3 | a region's fine painting: the photo's own luminance (features included) as flat grey value layers, and the colour as multiply / screen glazes — every region by default (2026-11-29) |
| `fieldStrokes` ×3 | the cloth, hair and skin strokes — over a glaze in the photo's own tones, measured where they land; over tone bands in the very colours of the tone layers under them |
| `portraitFeatures` | what no measurement finds (the jewellery, a garment's hue) over a glazed skin; the brows, eyes, lips, nose and ears from measured shapes where the skin is not glazed — run only when there is something to paint |
| `portraitInk` | the line art reconciled with the paint, and the under-jaw shadow — laid while a region is left for it to describe; with every region glazed each edge and strand is painted, and the batch lays none |
| `portraitDetail` | the eyes' detail over the glazed skin: the lid's line and its lashes, the fold, the lower lid, the iris with its ring, fibres, pupil and reflections, the corners — strokes designed on what the photo measures (`measurePortraitEye`), and plainer than the photo (the detail stage, 2026-11-29). Not laid over an unglazed skin; `stages: { detail: false }` turns it off, `detail` passes its knobs |

The photo's pixels are **measured, never copied**: every output pixel is a
flat layer's colour under mask values, or a stroke; each field the layers
are cut from is a mean over a neighbourhood of the photo. The batch is a
batch like any other — `--print` writes it without running it, `--dry-run
--preview` looks before committing, and the owner reads it in the editor
layer by layer.

```jsonc
// params.json — what is specific to ONE photo; everything else is a kernel's default
{
  "source": "photo",                       // the photo layer (an image layer at document size)
  "parseRect": [180, 80, 1070, 1260],      // parse this box of the photo
  "ink": "ink",                            // the line art: hidden under the painting, reconciled where a region is left for it (read, never written)
  "id": "painted",                         // the layers take <id>-cloth, <id>-hair, <id>-skin — each with its glaze and its strokes
  "regions": { "bottomProbe": [600, 840] },
  "seed": 7
}
```

`parseRect` matters: the parser sees one 512² picture whatever the layer's
size, so a subject that fills it parses cleaner. Measured on the portrait:
whole-photo, one ear all but vanishes and the hair swallows a shoulder; in
a box round the subject, the labels are the hand-made run's to the pixel.
The stored label map always covers the whole layer (background outside the
box). `above` places the painting (default: above the photo, or above the
line art when there is one), `names` titles the three regions, `keepInkVisible`
leaves the original line art showing under the painting, `stages` turns the
strokes, the features and the line art off.

**What is specific to one photograph is a parameter and never a default.**
The box that parses cleanly is a fact about a picture: it is given. Where
the glaze paints, the photo's own jewellery and garment hues are painted
already, so `jewellery`, `hueTint` and the line-art rules' boxes `inkRules`
are for what lies on a region the glaze does not paint — or for the line of
11-27 — and absent otherwise. How wide a stroke is, how far a boundary may
move, how wide a low-pass is, are the kernels' own defaults, measured on the
portrait line.

**`glaze`** says where the fine painting goes and how it is measured.
`glaze: false` is the line as it stood on 11-27: flat tone bands, the
features rebuilt from measured shapes, the line art on the paint.
`glaze: { regions: ["skin"] }` glazes the face alone — the hair and the
cloth keep their tone bands, their strokes' curve and their line art. The
kernel's knobs go in the same object: `levels` (the luma stops, one region),
`step`, `sigma` and `range` (the low-pass: plain at `range: 0`,
edge-preserving above it), `edge`, `glazes: false` (the values alone).

**The stack**, bottom to top: the hidden helper layers (each region's tone
field, and where the skin takes strokes), then the cloth's, the hair's and
the skin's groups in turn — the region's base and its one tone stop, its
glaze (the darkest value first, the tints last), its strokes — and over the
skin's strokes, when there is any, the features, then the line art. Every
made layer is the agent's and carries its `recipe`; re-running one is exact
— the ops read other layers, never a layer they write — and a re-run gives
the same pixels byte for byte.

**The four ops**, each usable on its own:

| op | makes |
|---|---|
| `portraitTone { source, id, names?, above?, regions?, levels?, skinSigma?, hair?, cloth?, faceWeight?, blush?, skinDabs? }` | the painting regions and their tones. `regions` are the region measurement's knobs (`smooth`, `snapStep`, `snapOut`, `darkLuma`, `backdropLuma`, `clothKeep`, `notch`, `notchFromEars`, `frame`, `bottomProbe` — an unknown one is refused). The layers: `<id>-<region>` (a solid in the darkest stop's colour, its mask the region), `<id>-<region>-t<k>` (one clipped solid per further stop), `<id>-skin-blush` (the skin's measured redness, clipped to the skin), and the hidden `<id>-<region>-field` (the luminance field the layers were cut from) and `<id>-skin-dabs` (where the skin takes strokes, as alpha: the region less the features and `skinDabs.margin` px round them — 7 by default — and, over `skinDabs.slope`, less wherever the shading turns faster than that many luma per px). `levels` per region (default the portrait's stops), `skinSigma`, `hair`, `cloth`, `faceWeight` and `blush` are the field and curve knobs. Each layer's `recipe` keeps the op and the curve it measured (`curve`, one list per region — left out of a re-run, which measures again) |
| `portraitGlaze { source, id, name?, region?, above?, below?, clipTo?, regions?, levels?, step?, sigma?, range?, glazes?, edge? }` | one region's fine painting, as flat layers. The photo's three channels are low-passed inside the region — features INCLUDED, read across the boundaries between regions and from the inside at the subject's own edge; the low-pass is edge-preserving above `range: 0` (a plain one thins a brow and dulls a lash line). The luminance becomes the solids `<id>` (the darkest stop, over the whole region) and `<id>-v1…` (each a grey at its stop, its mask the field's cumulative share from the stop below — a stop every `step`, 32, over the region's own range unless `levels` is given); each channel's ratio to that luminance becomes `<id>-rm` / `-rs` / `-gm` / … — a multiply solid whose colour is the least ratio, where the channel lies below its luminance, and a screen solid where it lies above it. Value × ratio is the smoothed channel again, to under one level of 255. `region` picks `skin` (default), `hair` or `cloth`; `above` places the layers, or `below` slips them under a named layer (which glaze layer comes out last is the region's to say); `clipTo` clips them to a layer; `edge` is how far the painting reaches past the region's edge before it fades out. Each layer's `recipe` keeps the stops and the measured `ratios` (the ratios are left out of a re-run, which measures again). The source needs its parse |
| `portraitFeatures { source, id, name?, above?, features?, ears?, jewellery?, hueTint? }` | one image layer: the brows from their own darkness map, the eyes from the sclera's top, the iris blob and the per-column lash run, the lips from the photo's redness with the parting at the per-column luma minimum, the nose from the luma minima beside the columella, the ears' tint, concha and helix. `features: { brows?, eyes?, lips?, nose? }` and `ears` choose what is painted; `jewellery` and `hueTint` are given or absent. The source needs its parse; a feature the parse does not find is skipped and named in the log |
| `portraitInk { source, ink, id, name?, above?, regions?, keep?, remove?, jaw?, overSkin?, neckline?, color?, opacity?, shadow? }` | the line art of `ink` reconciled with the paint by geometry — read, never written — as `<id>` (opacity 0.56) and the under-jaw shadow as `<id>-shadow`. Removed: ink outside the subject or within 6 px of its edge, the old feature lines, the `remove` boxes, ink on a dark top, compact specks, hair strokes against the measured flow, ink inside the hair; kept: everything in the `keep` boxes (an ear's outline lies on the edge) and the lines that still describe the paint; drawn: every kept stroke at one width and tone, the jaw line re-drawn as one curve tracked from the column `jaw.x` outward, the silhouette, the neckline. `overSkin: false` leaves the skin without ink (a line on a painted edge reads as a mask's; the jaw is then not looked for unless `jaw` names it), `neckline: false` inks no neckline, and `jaw: false` tracks the jaw and removes its stroke in the band but draws none — the shadow stays |
| `portraitDetail { source, id, name?, above?, eyes?, strength?, crease?, band?, liner?, lashes?, corner?, lower?, sclera?, iris?, pupil?, seed?, bake?, force? }` | 手绘肖像·眼睛细部 (the detail stage, 2026-11-29): the eyes' detail as one image layer of strokes designed on what `measurePortraitEye` (`src/paint/portrait-eye.ts`) reads off the photo, column by column — the opening and its two margins, the lash band, the fold, the iris as a circle through its sides, the pupil, the reflections, the corners. Painted: the fold's shade; the lash band (the lid's margin), dark at its line and fading upward; the lid's line, swelling toward the outer third and running a little past the outer corner (`liner.wing`, in iris radii); two rows of lashes out of the middle of the band — short and upright toward the inner corner, long and curled toward the outer one; the outer corner's shade and the inner corner's pink with its tear-duct light; the lower lid's light rim, the shade under it that is its thickness, a few lower lashes; the iris's limbal ring, radial fibres light and dark, the collarette, the pupil, the measured reflections, a bounce light; the upper lid's shade on the sclera. Every length is a fraction of the iris's radius; every opacity is scaled by `strength` (0..1.5). Each part is `false` or a record of its knobs (`lashes: { count, inner, outer, curl, opacity, under }`, `liner: { swell, wing, opacity }`, `iris: { fibres, ring, collarette, pupil, glints, bounce }`, …); `eyes` picks `"left"`, `"right"` or both (default). The two pupils are one size: an eye whose pupil could not be read takes the other eye's ratio to its iris, else `pupil` (default 0.25). The layer is strokes as data: `bake: true | "ts"` rasterizes it through the shared brush engine and keeps the recipe; by default (or `bake: "native"`) the layer keeps its records (`strokes`, the engine replays them) — with `bake: "native"` the file is their pixels too, baked by the engine; the painted-portrait batch passes it. The recipe keeps the op as given, the `seed` and what was measured (`measured`: left out of a re-run, which measures again). The source needs its parse, with both eyes in it |

Over a glaze the stroke layers take `palette: { from: source, bands }` —
the photo's own tones, measured where the strokes land, at fine stops; over
tone bands they take `palette: { curve: "<id>-<region>" }`, the curve the
tone layer recorded, and lie in the very colours under them. The skin's take
`toneBelow: 150` and the `skin-dabs` region.

### Version 13 — layer strokes (paint engine v2, strokes as data)

An image layer may carry `strokes`: the list of brush strokes the layer's
pixels are the rasterization of. Each record is
`{ brush: { ...paint-engine brush spec... }, points: [{ x, y, pressure?,
tiltX?, tiltY?, rotation?, wheel?, timeMs? }], seed }` — the same shapes the
native engine's `strokePath` v2 op takes (`brush` object = the full paint
spec: size/hardness/spacing/flow/opacity/shape dynamics/scattering/texture/
dual brush/color dynamics/transfer/pose/smoothing/wet edges/airbrush, partial
objects fill from defaults; bare points default to the mouse: pressure 1, no
tilt). Since 2026-12-07 the editor writes a pen's pose as the pen reported it —
`tiltX`/`tiltY` in −90..90, `rotation` in 0..360, `wheel` in 0..1, an axis at
its rest value left out — so a hand-drawn stroke replays with its tilt; a
mouse's or a finger's points carry `x, y, pressure` with the pressure 1, as
before. `timeMs` is a point's time on the stroke in milliseconds; a point
without one reads as 16 ms after the one before it, through the engine's live
entry as through its op entries (since 2026-12-07 — the live entry used to read
0, so with One-Euro, airbrush build-up or speed spacing a stroke that carried no
times painted live was not the stroke its record replayed to). The jitter is a
pure hash of `(seed, dab index, stream)`, so a record
re-paints bit-identically in any point chunking — items 36–38 (the agent
paints with a human's channels; human strokes replay exactly). Files using
the field claim `version: 13`.

- **Engine split (D1/D2)**: the brush spec renders ONLY through the native
  engine (`engine-rs/src/paint/` — the coverage-with-cap ink model, the
  measured-Photoshop tip profile). The TS headless path FORWARDS to it
  (field-knight P0.2): `applyOps` hands a `brush` op to `compo-rs
  paint-stroke` — the ONE shared v2 core (`paint_v2::stroke_v2_execute`)
  the native `apply` path also runs — so the pixels are byte-identical to
  the native path and `record: true` mirrors the stroke into the layer's
  `strokes`. Without the engine binary the error carries the build
  one-liner (`cd engine-rs && cargo build --release`); the legacy `tool:`
  family keeps its density semantics untouched. A layer's whole list of
  records replays through `compo-rs paint-strokes`, the same core in one
  process with the PNG decoded and encoded once; and the composite reads each
  tile's pre-stroke pixels off the layer itself instead of cloning the
  surface for every stroke (a 51,000-stroke replay on 1424×1796 went from
  118 s to 7 s, the file unchanged).
- **Op surface**: `strokePath { id, brush, points, seed?, record?,
  symmetry? }` paints through the engine and, with `record: true`, appends
  the executed stroke (brush + points + resolved seed) to the layer's
  `strokes`. `setStrokes { id, strokes | null }` (slice 2) full-block
  replaces the list.
- **Paint symmetry (T13)**: the op (and a stroke record) may carry
  `symmetry: { mode: "vertical" | "horizontal" | "dual" | "diagonal",
  center: [x, y] (the points' frame), rotation?: degrees }` — the engine
  renders the stroke plus its reflected passes under ONE opacity ceiling
  (`composite_union_many`), so overlapping dabs on the axis never
  double-darken. A record carries the field when the stroke painted with it
  (a replay without it renders one side only). Radial/mandala modes are a
  DEFERRED self-built item and refused by name.
- **What a stroke was painted under (v27, zlib selection v29, grain v30)**: a record may carry
  `lockAlpha: true` and `selection: { w, h, enc, data }` — the
  layer-local selection plane it was clipped to, `w`×`h` bytes 0..255, `data`
  its base64 under `enc`. `delta1` goes row by row: a row's header is its
  body's length as a LEB128 varint, `0` for a row equal to the one above (the
  row above the first is zero); a body is the row's first value, then tokens
  giving the row's `w − 1` deltas in order — `0x00, varint k` for `k` zero
  deltas, `c` (1..127) followed by `c` zigzag varints for `c` deltas as they
  come. When those bytes exceed 262,144, the encoder writes `enc: "zlib"`,
  a zlib stream of the same plane; a document holding that record needs v29.
  A plane whose zlib stream is longer than the larger of 262,144 bytes and an
  eighth of the plane is not carried
  (`src/paint/stroke-context.ts` and `engine-rs/src/paint/stroke_context.rs`
  are the two encoders; the editor paints such a stroke with the legacy brush).
  A reader inflates the stream under the plane's `w`×`h` and refuses one that
  comes out at any other size. A replay reads the context off the record
  when the caller passes none (`compo-rs paint-strokes`, the wasm shell's
  one-shot entry); `strokePath`'s own `selection` rectangle and the layer's
  `lockAlpha` are recorded with it. Under the lock the eraser does not remove
  alpha — the reference engine's rule. A reader that meets an `enc` it does
  not know refuses the record by name.
- **A mask stroke's record (v28)**: an engine record with `target: "mask"`
  painted a layer mask, not the layer's pixels. Its points are in the mask
  raster's own space — a canvas-sized mask's is the document's; a native-size
  one takes the layer transform, as pixel strokes do. Its brush is gray, the
  colour's luma, and its eraser a black brush: a mask is an opaque gray plane
  (the luma of its RGB; the alpha is never read), and the engine paints it
  under the transparency lock, so the plane stays opaque. The mixer is no mask
  tool: a mask stroke whose brush carries `mixer.enabled` paints as the plain
  brush, and its record says `mixer.enabled: false`. Such a record
  travels in a revision, in the editor's journal, and (since item 3.16) in a
  layer's `strokes` beside pixel records: `setStrokes` and `addStrokes`
  materialize the layer's pixels and its mask each from its own records (reset
  full-white for `setStrokes` when mask records are present; appended onto the
  existing mask for `addStrokes`), and `strokePath { brush, target: "mask",
  record: true }` records the stroke into `layer.strokes`. A standalone replay
  is `compo-rs paint-strokes <mask.png> <records.json> --mask`: every record
  must say `target: "mask"`, and without the flag none may — a record is never
  replayed onto the other raster by silence. `strokePath` with a `brush` takes
  `target: "mask"` since v28: it paints the layer's mask — created full-white
  and canvas-size when the layer has none — with the brush colour's luma
  (`erase: true` is black), and leaves the layer's pixels alone (moving the
  document to 28 only when `record: true` writes the record). A revision or
  layer `strokes` list that holds such a record takes the document to 28: a
  reader before it would paint the stroke onto the layer's pixels.
- **画布纹理通道 (T17 slice 2, self-built; on a record since v30)**: the op may
  carry `grain: { style: "noise"|"canvas"|"paper"|"dots", size?, seed?, depth }`
  — `depth` 0..1 is required; `size` is the tile in px (default 128) and
  `seed` defaults to 1. The engine folds it into the stroke's gate: at each
  pixel, by its place in the layer's own pixel plane, what the stroke deposits
  is multiplied by `1 − depth + depth × pattern`. So only the ink is textured —
  less ink landed, not lighter ink — and the raster under it is untouched; the
  eraser removes by the same factor, a mask stroke shows the texture as luma,
  and under a selection the two gates multiply. Per STROKE, deterministic,
  replayable. `record: true` writes the grain on the layer's stroke record, at
  the top level beside `brush`; a record that carries it takes the document to
  v30 — a reader before it would replay the stroke untextured — and a replay
  (`compo-rs paint-strokes`, the wasm shell's one-shot entry) reads it off the
  record as the op gave it. Both validators check its shape (`grainProblem`,
  `grain_shape_problem`). The wasm session painter takes the same field, at the
  op level.
  wasm session painter accepts the same field.

### The op surface

`compo apply` / MCP `compo_apply` take an ordered JSON array of ops. Every
op passes the guard first — a locked layer, or one that is (or may be) the
owner's, refuses a whole rewrite unless that op carries `force: true` (see
*Provenance* above). The table says what an op does; the guard says when it
asks first.

| op | what it does |
|----|--------------|
| `addLayer { layer, imageSource? | imageFile?, above? }` | insert a layer; `imageSource` imports an external file as `images/<id>.<ext>`, `imageFile` references pixels already in the project. A `.gif` source decodes to frame PNGs + an `animation` block (v7). `layer.kind: "solid"` with `solid.color` inserts a flat-colour layer — no file; the document moves to v25 |
| `updateLayer { id, patch }` | patch layer properties (never `imageFile` — pixels change through the import/replace ops; never `animation` — timelines change through setLayerAnimation). A value of `null` clears its optional field — `clipTo: null` releases a clip |
| `removeLayer { id }` · `reorderLayer { id, above? }` | delete · move (`above: null` = bottom). `removeLayer` takes the layer — and a folder with everything under it, at any depth, each of them through the guard. Both settle clips over what they change: a layer reordered into a stack joins it, and a clip whose base was taken or that no longer holds after the op is released — a clip already off its base is left as written |
| `setMask { id, file? | source? | fill? | region?, enabled? }` | attach a raster mask. `region: {x,y,w,h}` builds one from a doc-space rect — the bridge from a coarse semantic box (e.g. a vision model's "head is here") to an exact mask: `snap: true` keeps only pixels with layer alpha > 60 inside the rect, `invert: true` flips to erase-the-region, `contract: n` shrinks the rect n px first (halo tighten). `subject: { model?, threshold?, feather?, mode? }` — PS 选择主体 as a session: the u2net-family ML matte (onnxruntime-node, the same engine the editor's 选择主体 and `probe --subject` ride) becomes the layer's reveal mask (white reveals); `model` picks the model id; `threshold` 0..1 binarizes the edge; `feather` 0..60 px softens it; `mode` `add`/`subtract` folds the matte into the layer's EXISTING mask (union / carve — needs a mask, sizes must match); `invert` flips it like every source; deep layers refused |
| `setMask { id, keyColor?, keyTolerance? / colorRange?, enabled? }` | two color-keyed mask builders over the layer's own pixels. `keyColor: [r,g,b]` + `keyTolerance` (Chebyshev, default 40) is the F4 magic wand — keyed pixels conceal, `invert: true` keys the subject instead (hard edges). `colorRange: { color?, sampleAt?, fuzziness? }` is PS Select > Color Range — normalized RGB distance to the sample (explicit `color` or sampled from the layer at layer-local `sampleAt {x,y}`; `fuzziness` 0..100, default 40) reveals within the band and falls off linearly to conceal at twice the band (the editor kernel's exact falloff, shared function); top-level `invert` flips the soft selection. Exactly one source per call |
| `setMask { id, luminosity?, enabled? }` | the luminosity mask (the ⌘⌥2 semantic): the layer's own brightness is the reveal strength — `black` (0..250, default 0) and `white` (5..255, default 255) bound the revealed band, `feather` (luma units, default 0) softens both edges; top-level `invert` flips the soft mask. Exactly one source per call |
| `clearMask { id }` | drop the mask |
| `addMark { mark: { rect, text, layerId? } }` | a review mark from the agent: a document-space rect `[x, y, w, h]` and a sentence — drawn on the editor's canvas and listed in its 审阅标记 panel (see Corrections and review marks) |
| `resolveMark { id, note? }` | answer a mark, whoever wrote it, with what was done |
| `removeMark { id }` | remove the agent's own mark; an owner's note is answered with `resolveMark`, never deleted by the agent |
| `setMask { id, faceParse?, enabled? }` | a semantic mask from a face parse: the named classes of a layer's `faceParse` label map become the reveal — the names of the parser's 19 labels (`background`, `skin`, `lBrow`, `rBrow`, `lEye`, `rEye`, `glasses`, `lEar`, `rEar`, `earRing`, `nose`, `uLip`, `lLip`, `neck`, `necklace`, `cloth`, `hair`, `hat` — the sides as the picture's left and right; measured on the label map: 12 is the upper lip, 13 the lower, 14 the neck, 16 the cloth), the unions `lips` (both lips) and `mouth` (the whole mouth: its inside and both lips; `mouthInside` is label 11 alone), side-first spellings such as `earL` and `browR`, and/or raw label numbers. `from` names the parsed layer (default: the masked layer itself); another target gets the mask in its own mask space, resampled through document space (a layer without pixels gets a canvas-sized one). The photo layer must carry a parse (`faceParse { id }`) |
| `refineMask { id, expand?, smooth?, shiftEdge?, contrast?, feather?, guided?, snap?, invert? }` | refine the layer's mask in place — the editor's own kernels, so 选择并遮住, Select › 修改 and Select › 羽化 and this op agree bit for bit. The start is the layer's mask, or its own transparency when it has none (the mask is created). The order is fixed: `expand` (+px / −px, binary at the 128 threshold) → the 选择并遮住 chain `smooth` (open+close radius) · `shiftEdge` (±px, soft) · `contrast` (S-curve gain) → `feather` (px, three box passes ≈ a gaussian) → `guided { radius, edgeThreshold? }` (an edge-aware feather: the boundary softens except across image edges at or above the Sobel-luma threshold, default 120) → `snap { radius, edgeThreshold? }` (the magnetic rule: the outline moves onto the image edges it reaches within the radius — an overshoot is pulled back, an undershoot grown out, nothing moves where no edge is in reach; it hardens where it moved, so feather after it) → `invert`. `guided` and `snap` read the layer's own pixels and refuse a rotated layer. The Rust engine mirrors the op mask for mask (`scripts/rust-refine-mask-parity.mjs`); for `guided` / `snap` it reads the layer 1:1 and refuses a layer of another size than its mask, where the TS engine resamples |
| `setLayerStyle { id, file, style, blend? }` | apply one style from a Photoshop styles library (`.asl` — the Styles panel's Export Styles format) onto a pixel layer: the style's effects map to compo's own effect vocabulary through the same corpus-verified path the PSD import rides (pattern overlays stage the library's own pattern pixels as `images/<id>.style-pattern-N.png`, row-flipped at the asset like PSD patterns). `style` is the zero-based index, the exact library name, or its display name (the part after `=` in PS's `key=name` entries). `blend: "apply"` also takes the style's blend mode/opacity/fill opacity when the library carries them (default `keep`). `compo asl <file>` lists a library |
| `exportStyles { file, layers? }` | the round-trip's write half: layers' effects → a Photoshop-loadable `.asl` written to `file` (a filesystem path, mirroring setLayerStyle's read). `layers` names the layers whose effects become styles (name = style name, id = style id); default: every pixel layer carrying effects, in manifest order. Pattern overlays embed the referenced project PNG's pixels into the library's pattern section with deterministic `cpt-<hash>` ids (rows flipped back to file order; 16-bit patterns refuse — patterns export as 8-bit). Only ENABLED effects export — a style is what the layer shows. Verified write→parse round-trip on Adobe's shipped Abstract Styles.asl plus the full vocabulary field-for-field |
| `contentAwareScale { id, width, height }` | seam carving (Avidan–Shamir) baked into the layer PNG: vertical seams carry the width change, horizontal the height; the energy is the dual-gradient of luma + alpha, so cut-out subjects are as protected as luma edges. Low-energy seams are removed (shrink) or duplicated as neighbor averages (grow, up to 2× per axis); the placed scale resets — transform.width/height become the new size at the same x/y. Layer rotation must be 0; deep layers refused. Agent-first (the editor's transform UI stays uniform-scale) |
| `contentAwareMove { id, region {x,y,w,h}, to {x,y}, seed? }` | PS's Content-Aware Move baked into the layer PNG: the region's pixels paste at `to` (clipped at the raster edges) and the source hole content-aware fills from the surrounding content through the multi-scale PatchMatch engine — the fill runs BEFORE the paste, so it never samples the moved object. `seed` makes the fill deterministic (default 7). Layer-pixel coordinates; the transform stays untouched. Same guards as warp; agent-first |
| `cleanMatte { id, radius?, minSaturation?, maxLuminance? }` | pixel-level matte cleanup baked into the layer PNG: drops dark semi pixels (`luminance < maxLuminance`, default 0.45) with saturation below `minSaturation` — ground-shadow residue dies, pale glow falloff survives — and recolors the remaining fringe from the nearest opaque pixel within `radius` (PS defringe). Validated on pixel-art: zero subject loss where the ML matte cut 2%; the luminance gate came from production (a first pass without it ate the outer ring of a golden magic circle) |
| `frequencySeparate { id, radius }` | PS Frequency Separation: the layer splits into TWO layers at the same stack slot — LOW (box-blurred at `radius`, keeps the layer's id, name + " 低频") and HIGH above it (`<id>-high`, name + " 高频", `blendMode: linear-light`), the original alpha riding both. `high = (orig − low)/2 + 128` and Linear Light is `d + 2s − 1`, so the pair reconstructs the original to ±1/255 — retouch color/light on the low, the texture on the high survives. radius 0.5..250 px. Plain Normal-blend pixel layers only (flatten first); deep layers refused |
| `applyImage { id, source: {layerId, channel?}, blendMode?, opacity?, invert? }` | PS Apply Image (v1, **agent-only**): a source layer's channel blends into this layer's MASK through the grayscale mode (creating the mask when absent — then the first source lands alone). Channels: `luminosity` (house 0.2126/0.7152/0.0722), `red`/`green`/`blue`, `alpha`; source PNG must match the target's pixel size. `blendMode` from the grayscale set `normal·multiply·screen·add·subtract·darker·lighter·difference·overlay·hard-light·soft-light` (default multiply); `opacity` mixes toward the source; `invert` flips the channel first |
| `calculations { id, source1: {layerId, channel?}, source2: {layerId, channel?}, blendMode?, opacity?, invert1?, invert2? }` | PS Calculations (v1, **agent-only**): two source channels blend through the grayscale mode into this layer's MASK (creating it when absent — then source1 lands alone and source2 blends onto it). Same channels, modes and size rule as applyImage; `invert1`/`invert2` flip each source first |
| `puppetWarp { id, pins: [{src, dst}], mode?, density?, expansion? }` | PS Puppet Warp (操控变形, **agent-only v1**): ARAP mesh deformation baked into the layer PNG. Pins are doc-space (src = where placed, dst = where moved to); the mesh follows the layer's opaque silhouette; `mode` rigid/normal/distort (PS's three, default normal); `density` fewer/normal/more (the mesh grid spacing); `expansion` grows/shrinks the mesh beyond the opaque region (px, default 2). The result is baked — old pixels outside the deformed mesh vacate to transparent; the transform stays; layer rotation must be 0; deep layers refused; plain Normal-blend pixel layers only. `puppetWarp` metadata rides the layer (additive field). At most 64 pins |
| `warp { id, corners }` | four-corner free distortion (PS Ctrl-drag transform-corner), baked into the layer PNG: convex quad = exact perspective, folded = two triangles along the TL-BR diagonal. The transform moves to the warped shape's whole-pixel bounds; layer rotation must be 0 and deep layers are refused. The engine is the editor's DistortWarp port |
| `heal { id, region, mode?, seed? }` | content-aware fill baked into the layer PNG — the editor spot-heal engines, agent-drivable: `content-aware` (default) rebuilds the hole from surrounding texture via multi-scale PatchMatch, `texture` smooth-fills from the hole's own edges, `proximity` copies the best-matching nearby patch. Throws when nothing opaque surrounds the region (an erase, not a heal, is the right move there) |
| `importImage { as, source? | fill? }` | stage pixels once under `images/<as>.<ext>` for many layers to share; re-import overwrites |
| `definePattern { id, file?, rect? }` | PS Edit › Define Pattern: the layer's pixels within `rect` (LAYER pixel coords — a tile is the layer's own content; doc placement is irrelevant) bake to a project PNG the pattern stamp / pattern overlay / fill reference by path. Transparent px are preserved (RGBA). Default rect: the layer's opaque bounding box (alpha > 12); default file: `images/<id>.pattern-N.png` (N counts the layer's existing patterns). Deep layers refused — patterns are 8-bit |
| `replaceImage { id, source? | fill? }` | swap a layer's pixels in place — id, transform, mask and blend survive; the file is overwritten, so every layer sharing it updates |
| `setLayerAnimation { id, animation | null }` | v7 GIF timeline as a full-block replace (retime / delete / duplicate are array edits); re-syncs `imageFile` to the new first frame, `null` strips the timeline |
| `setTimeline { timeline \| null }` | v12 document timeline (Genesis 时间维): `{ fps 1..120, frameCount 1..1024, loopCount 0..65535 }` full-block replace; `null` strips. GIF/APNG render `frameCount` frames of the keyframed tree; stills pose frame 0 |
| `setKeyframes { id, keyframes \| null }` | v12 keyframe poses on an image layer (requires `doc.timeline`): strictly-ascending `t` 0..1, per-property carry-forward, `easing` into the arriving keyframe, `along` rides a saved doc path; `null` strips |
| `setSwatches { swatches \| null }` | v12 named palettes (Genesis 色板): `{ name, colors: ["#rgb"\|"#rrggbb"] }` full-block replace; `null` strips |
| `paintBucket { id, at, color?, tolerance?, contiguous?, gapClose?, expand? }` | 油漆桶 (T14): flood fill at `at` (doc px) through `src/paint/bucket.ts` — the editor tool's exact math; `tolerance` 0..1 Chebyshev with the wand's soft tail (default 32/255), `contiguous` true = flood only the joined region, `gapClose` r bridges gaps ≤ 2r (morphological closing of the match map, the fill then intersects the ORIGINAL match), `expand` dilates the fill outward; samples the layer's own pixels; no `color` = a no-op fill in the seed's own colour (still expands) |
| `erasePathAt { pathId, at, radius }` | 按交点擦除 (T16 slice 2): split the stored path's subpaths at the circle (`at` doc px, `radius` px) — anchors inside drop out, surviving runs (≥2 anchors) become separate subpaths; a fully-erased path is removed; no hit = a no-op. The editor's 路径面板 button arms one canvas click (radius = half the brush size) |
| `paintPowerStroke { id, points?, pathId?, size?, color?, opacity? }` | PowerStroke 逐节点宽度 (T16, additive): the variable-width ribbon through inline `points` (per-point `width` = px diameter) or a stored `pathId`'s anchors (missing widths take `size`, default 8) — the editor's 描边路径 PowerStroke mode runs the same `powerStrokeCoverage`; `opacity` 0..1 over-composite |
| `lassoFill { id, points, color? }` | 套索一手势填充 (T14): rasterize the doc-space polygon (even–odd, `pathfill.ts`'s kernel) and fill it — the editor's lasso-fill gesture runs the same rasterizer+fill |
| `toneBands { source, id, name?, above?, mask?, levels?, bands?, blur?, clip? }` | 色调分带 (v25): measure a source layer's luminance→colour curve and write it as solid layers. `mask: { layer, channel? }` limits the read to a layer's mask or alpha (default: the whole canvas); `bands` (2..12, default 5) or explicit `levels` (ascending luma stops, 0..255); `blur` (px, default 4) is the low-pass the tones are read through. The layers land above `above` or the source: a base in the darkest stop's colour over the region, then one clipped layer per further stop (`clip: false` leaves them unclipped), each masked by the ramp from the stop below — between stops the picture blends from one measured colour to the next. Stops are equal-population quantiles that never sit closer than 6 luma levels, so a region with fewer tones than asked yields fewer layers (one tone = the base alone), and a stop that measured the previous stop's colour again is dropped (a flat backdrop measures its own colour at more than one luma). Each layer carries its `recipe`; the files are `images/<id>.mask.png` and `images/<id>-t<k>.mask.png` |
| `fieldStrokes { source, id, name?, above?, mask?, radius?, spacing?, length?, width?, opacity?, hardness?, step?, minCoherence?, erode?, taper?, jitter?, shift?, palette?, seed?, bake?, toneBelow? }` | strokes from a direction field: the structure tensor of the source's luma averaged over `radius` (default 6), on the region's own pixels only (`mask` as `toneBands` takes it; absent = the source's opaque pixels, else the canvas). Seeds `spacing` px apart (default 4) are followed along the flow for `length` px (default 12..30) as strokes of `width` (default 1..2) at `opacity` (default 0.35..0.65); each takes the palette colour nearest its own mean luma (`palette`: measured the way `toneBands` measures, `bands` or `levels` through `blur`, or given as `colors`; or `curve`, naming a layer `toneBands` or `portraitTone` made, whose recorded curve is the palette — the strokes then lie in the very colours under them). `jitter` varies the colour per stroke, `shift` is the chance of taking a neighbouring level, `minCoherence` (default 0.1) is where a stroke stops trusting the field, `taper` fades its ends, `erode` keeps seeds off the region's edge, `toneBelow` keeps them off the dark of creases. One `seed`, one plan. The layer lands above `above` or the source, as `strokes` replayed by the native engine (the default, at most 10,000 records), or baked with no cap and a `recipe` (see *Strokes from a direction field*): `bake: 'native'` has the paint engine rasterize the plan's own records in one pass — the records' file, byte for byte; `bake: true` / `'ts'` rasterizes through the shared TS brush engine, another rasterizer, kept for the recipes recorded before 2026-11-28. The Rust engine mirrors the op — records and `bake: 'native'`, the same file byte for byte (`scripts/rust-field-strokes-parity.mjs`); it refuses `bake: true` / `'ts'`, and a source, a `palette.from` or a mask plane the compositor would alter first (a transform, opacity, a mask, effects …), naming the TS CLI as the way. `palette.bands` is 1 or more; `palette.levels` a non-empty list of finite luminances |
| `portraitTone { source, id, names?, above?, regions?, levels?, skinSigma?, hair?, cloth?, faceWeight?, blush?, skinDabs? }` | 手绘肖像·色调 (the painted portrait): the three painting regions — skin, hair, cloth — measured against the photo (the face parser's class shapes, smoothed, hole-filled, their boundaries moved onto the photo's luminance steps and smoothed along their tracks), and each one's shading as a tone curve in flat colour layers: a base solid under the region, one clipped solid per further stop, and the skin's blush (its measured redness). The hidden `<id>-<region>-field` layers keep the luminance field a stroke layer reads; `<id>-skin-dabs` keeps where the skin takes strokes (the region less the features and 7 px round them, as alpha). `regions` carries the region measurement's knobs, `levels` the stops per region; an unknown key is refused. The source needs its parse. Every layer carries its `recipe` (see *The painted portrait*) |
| `portraitGlaze { source, id, name?, region?, above?, below?, clipTo?, regions?, levels?, step?, sigma?, range?, glazes?, edge? }` | 手绘肖像·罩染 (the painted portrait, 2026-11-29): one region's fine painting as flat layers — the photo's three channels low-passed inside the region, features included (edge-preserving above `range: 0`), its luminance as the grey solids `<id>`, `<id>-v1…` whose masks are the cumulative shares of the field between stops (every `step`, 32), and each channel's ratio to that luminance as a multiply solid `<id>-<c>m` (below 1) and a screen solid `<id>-<c>s` (above 1); `below` slips them under a named layer, `edge` is how far they reach past the region. The recipe keeps the stops and the measured `ratios` (left out of a re-run). `region` picks skin (default), hair or cloth; the source needs its parse |
| `portraitFeatures { source, id, name?, above?, features?, ears?, jewellery?, hueTint? }` | 手绘肖像·五官: the brows, eyes, lips and nose painted on one image layer from shapes measured on the photo — the brows' own darkness map, the lid over the sclera, the iris blob and the lash run per column, the lips' redness with the parting at the luma minimum, the nostrils at their luma minima — and the ears' tint, concha and helix. `features: { brows?, eyes?, lips?, nose? }` and `ears` choose what is painted; `jewellery` (`stones`, `dangles`, `chain`) and `hueTint` (a box) are points read off the photo by eye — given, or absent. The source needs its parse |
| `portraitInk { source, ink, id, name?, above?, regions?, keep?, remove?, jaw?, overSkin?, neckline?, color?, opacity?, shadow? }` | 手绘肖像·线稿: the line art of the `ink` layer — read, never written — reconciled with the paint by geometry, as `<id>` at `opacity` (default 0.56), and the under-jaw shadow as `<id>-shadow`. `keep` boxes protect ink no rule may remove (an ear's outline lies on the subject's edge); `remove` boxes drop shapes the paint replaced; `jaw` names the box and the column the jaw line is tracked outward from. The source needs its parse |
| `portraitDetail { source, id, name?, above?, eyes?, strength?, crease?, band?, liner?, lashes?, corner?, lower?, sclera?, iris?, pupil?, seed?, bake?, force? }` | 手绘肖像·眼睛细部 (the detail stage, 2026-11-29): the eyes' detail as one image layer of strokes designed on what `measurePortraitEye` (`src/paint/portrait-eye.ts`) reads off the photo, column by column — the opening and its two margins, the lash band, the fold, the iris as a circle through its sides, the pupil, the reflections, the corners. Painted: the fold's shade; the lash band (the lid's margin), dark at its line and fading upward; the lid's line, swelling toward the outer third and running a little past the outer corner (`liner.wing`, in iris radii); two rows of lashes out of the middle of the band — short and upright toward the inner corner, long and curled toward the outer one; the outer corner's shade and the inner corner's pink with its tear-duct light; the lower lid's light rim, the shade under it that is its thickness, a few lower lashes; the iris's limbal ring, radial fibres light and dark, the collarette, the pupil, the measured reflections, a bounce light; the upper lid's shade on the sclera. Every length is a fraction of the iris's radius; every opacity is scaled by `strength` (0..1.5). Each part is `false` or a record of its knobs (`lashes: { count, inner, outer, curl, opacity, under }`, `liner: { swell, wing, opacity }`, `iris: { fibres, ring, collarette, pupil, glints, bounce }`, …); `eyes` picks `"left"`, `"right"` or both (default). The two pupils are one size: an eye whose pupil could not be read takes the other eye's ratio to its iris, else `pupil` (default 0.25). The layer is strokes as data: `bake: true | "ts"` rasterizes it through the shared brush engine and keeps the recipe; by default (or `bake: "native"`) the layer keeps its records (`strokes`, the engine replays them) — with `bake: "native"` the file is their pixels too, baked by the engine; the painted-portrait batch passes it. The recipe keeps the op as given, the `seed` and what was measured (`measured`: left out of a re-run, which measures again). The source needs its parse, with both eyes in it |
| `setPerspective { perspective \| null }` | 透视助手 (T13, additive): `{ mode: "one"\|"two"\|"three", horizon, vanishingPoints: [{x, y} × 1\|2\|3] }` full-block replace (the third VP may sit off-horizon for zenith/nadir; coords finite within ±1e6); `null` strips — a painting aid, never rendered; the editor's 透视吸附 projects strokes onto its rays at capture |
| `paletteApply { id, swatch, index, target }` | v12 stamps a swatch color onto `shape.color` / `shape.stroke.color` / `text.color` (a copy, not a live reference — re-stamp after palette edits) |
| `alignLayers { ids, to, edge }` | move transform frames to canvas or group-union edges/centers (left/hcenter/right/top/vcenter/bottom); bounds from the transform frame or PNG-header natural size; x/y land on integers |
| `distributeLayers { ids, axis }` | even center spacing between the extremes (≥3 layers; extremes hold still) |
| `faceOutline { id, into, w?, h?, guides? }` | the master workflow's L1 — the LINE ART layer: the fitted tables + feature shapes + accessories drawn as two-weight ink (light construction guides, dark measured contours) over the photo's own paper tone, into `into's` raster. Composited over the photo at ~0.55 opacity it is the GEOMETRY GATE: lines hugging the photo's edges = the green light for colour. Consumes the same tables the renderer consumes (one geometry source — the line art cannot disagree with the paint) |
| `faceParse { id, modelRoot?, rect? }` | the face-parsing label map (Genesis face line, optional — also feeds `faceFit`'s per-side brow shapes (v21) when present): run the 19-class BiSeNet-R18 (`models/face-parse-r18.onnx`, CPU ~120 ms, once per fit) over the layer's photo — or over `rect` `[x0, y0, w, h]` of it: the model sees one 512² picture whatever the layer's size, so a subject that fills it parses cleaner (the stored map still covers the whole layer, background outside the box) — and store the SEMANTIC regions — skin / per-side ears / brows / eyes / nose / lips / hair / neck / cloth — as RLE pairs on the layer's `faceParse` (v20). The error carries the fetch one-liner when the model is absent. Zero photo pixels in the output |
| `faceFit { id, modelRoot? }` | the dense face read + fit (Genesis face line): matte (u2net), masked low-pass field, palette (skin/hair from luminance percentiles, plus the measured crown stop), light-placement grid (two-stage damped fit vs our own renderer), geometry (YuNet rows when the native CLI is present, a pure-TS fallback otherwise), and the MEASURED silhouette tables (v15: `outline` / `hairHalf` / `hairDens` / `earBand` / `paper`; v17 adds `outlineL` / `outlineR` / `hairlineCols`; v18 adds `hairHalfL` / `hairHalfR` — the crown lean; v19 adds `earBands` (per-side ear windows + the measured earring); v22 adds `earBands.poke` (the measured visible-ear poke past the cheek line — the render caps the ear-window cut to it) — this person's geometry, not the canon template's) → stored as the layer's `faceFit` (v19). Zero photo pixels in the output |
| `faceRender { id, into, w?, h? }` | render the fitted face into `into`'s raster — the analytic pipeline (renderHead) × the fitted parameters; the painting is fully generated |
| `planStrokes { id, into, seed?, hairStrands?, hairLocks?, flyaways?, glints? }` | plan the face-detail strokes from `id`'s faceFit — hair strands (field-sampled colours, silhouette-clamped; `hairLocks` adds LOCK clumps on top: one tone per lock, 3-5 strands each, some forking mid-way), flyaways, brow hairs, lash clusters, iris accents, the lip gloss, and the hair GLINTS (elongated lit strokes along the flow direction in the field lit band — the anisotropic shine as data) — appended to `into`'s strokes and materialized through the native v2 core. Same seed = same plan |
| `faceDetail { id, into, regions?, scale? }` | local high-resolution repaint: re-render the fitted frame at `scale`× (default 3) and box-average the named regions back onto `into`'s raster — regions `eyeL eyeR earL earR mouth nose` (default: all six), everything outside them untouched. The fit's aspect must match the raster (scaleFit scales a fit, it does not re-frame) |
| `convStrokes { id, strokes: [{tool, points, size, strength}] }` | v16 convolution-as-data: append the records to the layer's `conv` AND materialize them in list order through the shared TS kernels (blur/smudge/warp/dodge/burn/sponge; smudge carries its colour buffer dab-to-dab) — the layer PNG is the rasterization of the list. Paint-target rules apply (locked/rotated refused) |
| `softenBoundary { id, from?, size?, strength? }` | plan small blur records walking the faceFit's MEASURED silhouette edges (the v15 tables — face outline + hair curtains) and apply them through convStrokes semantics; `from` names the fit layer (default `id` itself). The face line's soft-focus pass, persisted as data |
| `paintProcedural { id, kind, seed?, scale?, … }` | procedural asset paint (Genesis): grain / clouds / checker / stripes / dots / glow into the layer (or rect), `blend: 'paint' (source-over, default) | 'replace'`, `alpha: 'preserve' (default — the pass is masked by the layer's own alpha; field-knight P0.3) | 'overwrite' (the whole rect)`; transcendental-free math, bit-identical across engines |
| `faceTemplate { x, y, w, h, turn?, lightDeg?, mode?, name? }` | measured-outline face-construction template (Genesis north-star ①): the silhouette is a Catmull-Rom spline through anchors measured on a real model photo — hairline-arch hair mass flanking the face (box = crown→chin, face = 0.80h), feature lines at the measured fractions (brow 30% / eye 43% / nose 74% / mouth 82% of faceH), five-eye almonds, Asaro plane blocks lit from `lightDeg`; paints a new `images/face-N.png` layer; deterministic. `mode: 'render'` shades the head instead (单光源明暗, stage ②): analytic height field → Lambert with `lightDeg`/`elev`, `ambient`/`contrast`, region coloring (skin/hair/brow/eye/lip, stage ②.5) |
| `strokePath { id, tool, points?, pathId?, discrete?, source?, target?, selection?, mode?, tolerance?, sampling?, limits?, background?, protectForeground?, image?, pattern?, aligned?, stampMode?, size?, hardness?, opacity?, strength?, color? }` | the editor's brush family, headless: brush/eraser run the shared density `Stroke` engine, the convolution tools (blur/smudge/warp/dodge/burn/sponge) run the editor's own kernels (`src/paint/conv.ts`), and `color-replace` recolours matching pixels through the shared kernel (`src/paint/replace.ts` — Chebyshev RGB match with a soft tolerance tail, `mode` hue/saturation/color/luminosity via the W3C non-separable blends, `sampling` continuous/once/background, `limits` contiguous/discontiguous/find-edges; the editor's Shift+B tool stamps the same math), and `stamp` brushes a source raster back onto the layer: `image` = a project-relative source painted 1:1 aligned (the headless history brush: stage the state you want with importImage, then stamp it back), or `pattern` = a project-relative tile that repeats across the layer in doc space (PS's pattern stamp; `aligned` true — the default — anchors the tile grid at the document origin, false re-anchors it at each stroke's first point; exactly one of `image`/`pattern`); `tolerance` 0..1 arms the art-history gate — paint only where the CURRENT pixel differs from the source by more than that Chebyshev distance, full above it, none below ¾ of it (PS's art history brush Tolerance; absent/0 paints everywhere — the plain history brush); `stampMode` normal or a non-separable blend taking hue/saturation/luminosity from the source; the editor's Y tool paints from any history state through the same kernel (its options bar carries the art-history tolerance), and `background-eraser` is PS's edge-aware eraser: each dab samples the colour under its centre (`sampling` continuous/once/background) and erases matches within `tolerance` (default 0.5) through the brush coverage — the soft tolerance falloff IS the edge preservation, anti-aliased boundaries erase partially; `limits` contiguous/discontiguous (find-edges is colour-replace-only and refused), `protectForeground` shields pixels within tolerance of `color` (a shielded pixel also breaks contiguity); the write is the eraser's — alpha and RGB scale together `points` is a doc-space polyline — the stroke INTERPOLATES along segments at the tool's spacing (brush/eraser 2.5% of size, clone/color-replace 15%), drag-brush semantics; `discrete: true` opts out and stamps only at the given points; `pathId` strokes a STORED document path instead (描边路径 — every subpath strokes separately through the same engines, holes never connect; the editor's 描边… dialog is the same walk over the live layer). Locked layers and anisotropic/rotated transforms are refused with the editor's paint-target rules. `clone` stamps source pixels along the path — `source {x, y}` is the sampling anchor in doc px (PS's Alt+click); the offset (source − points[0]) stays aligned along the path and every stamp samples the pre-stroke pixels. `target: "mask"` routes the stroke to the layer's mask raster instead of its pixels: doc-space (no transform mapping), brush/eraser only, the colour's luma is the reveal strength (white reveals, black conceals), and a layer without a mask gets one created full-white on first stroke. `selection {x, y, w, h}` is a doc-space clip rect — the stroke only lands inside it (the interactive brush's selection rule, remapped through the same doc→local mapping) `dynamics` (brush/eraser only, deterministic): `sizeJitter` (0..1 of the base size), `minSize` (0..1 the smallest dab's share), `opacityJitter` (dabs the density multiplier 1−jitter×rand), `seed` — the per-dab variation keys on a seeded integer hash identical across engines, so a jittered stroke replays bit-identically (agent-first; the editor's brush runs the same engine) |
| `applyLensProfile { id, model, maker?, focal?, parts? }` | apply a per-lens calibration from the bundled lensfun database (1250+ lenses, CC-BY-SA — see NOTICE.md): fuzzy-matched model interpolated at the shot's focal length; `parts` gates distortion (ptlens/poly3/poly5), TCA (per-channel poly3) and vignetting (pa) — all by default. The editor's 滤镜 › 镜头配置库 dialog drives the same math |
| `liquify { id, strokes, cell? }` | Photoshop's Liquify as replayable brush strokes over a dense displacement field (`src/paint/liquify.ts` — the editor's 液化… dialog runs the identical walk, so the same strokes give a bit-identical result). Tools: forward/twirl-cw/twirl-ccw/pucker/bloat/push-left/reconstruct/smooth/freeze/thaw brushes plus the global reconstruct-all/freeze-all/thaw-all/invert-freeze; each stroke is `{tool, size, pressure, rate?, density?, points, amount?}` in doc px |
| `paintGradient { id, from, to, colors?, stops?, type?, reverse? }` | the gradient tool's math headless: fg→bg linear (default) or radial sweep over the layer, `from`/`to` endpoints in doc space; `reverse` flips the ramp. `stops` overrides `colors` with the editor tool's multi-stop ramp (sorted pos 0..1, optional per-stop alpha 0..1 — the painted alpha follows it, so a transparent stop fades to nothing) |
| `addPath { path }` | store a named document path (the 路径 panel's data, v10): `{id, name 1..80, subpaths}` with doc-px geometry; ids unique among paths; first use bumps the file to 10 |
| `updatePath { id, name?, subpaths? }` | rename and/or replace a path's geometry (same validation as addPath; the id never moves) |
| `deletePath { id }` | remove a path; deleting the last one drops the `paths` array entirely |
| `pathToMask { pathId, layerId, invert? }` | rasterize a stored path through the shared subpath kernel (booleans honored) into a grayscale layer mask — luma = reveal strength, so a subtract hole in the path stays a hole in the mask; `invert` fills the mask with the path's inverse |
| `pathFromImage { image, threshold?, tolerance?, name? }` | 选区转工作路径 headless: trace a canvas-sized project image's ALPHA into bezier subpaths (crack-lattice boundary following, DP at `tolerance` px — PS 容差, holes become subtract loops, corners stay corner anchors, smooth runs carry cubic handles); stored as a named path, first use bumps to v10. The editor's 选区→路径 button runs the same kernel on the live selection |

`imageSource` / `source` accept 16-bit PNGs, EXR and Radiance `.hdr` files
verbatim (a full decode validates them before anything is written; the
project bumps to version 5). A `replaceImage` whose source changes the
container (`.png` → `.exr` → `.hdr` or the reverse) keeps the file stem,
repoints every layer sharing the old asset, and drops the old file.

`fill` synthesizes PNGs procedurally — a `background` hex color plus
`rect`/`ellipse` shapes (hex colors) — so masks and solid washes need no
external script. On masks, luma is the reveal strength: `#ffffff` full,
`#808080` half.

#### The apply report

`compo apply` and MCP `compo_apply` answer with more than a count. The
report names the layers the batch **touched** (added, or different after
it), the layers it **removed**, and the image files it **wrote**, and
carries a **receipt** per touched layer: the raster size, the bounds of
its pixels (raster space, and document space when the layer is unrotated),
the share of the raster that is opaque and the alpha-weighted mean colour —
and, with a mask, the mask's size, the share of it that reveals (`reveal`,
the mean luma), the bounds of the revealed area and an ASCII map of it. A
layer whose pixels or mask the batch wrote also gets a thumbnail (its
visible pixels over a checker, ≤ 128 px), returned as MCP image content;
the text lists the images in order under `images`. A mask that reveals 94%
of a head is visible in the same turn as the op that made it.

An `updateLayer` patch accepts `null` for any optional layer field and
clears it: `{ "clipTo": null }` releases a clip. `undefined` cannot be sent
over JSON, so before this rule a clip could be made but never released.

**Dry run and preview.** `compo apply <dir> <ops> --dry-run` (MCP `dryRun:
true`) runs the batch on a scratch copy of the project and returns the same
report and receipts with nothing saved — an op that writes outside the
project (an export to a named path) is skipped too. `--preview [out]` (MCP
`preview: true`) also renders the result and returns it as an image ≤ 1024
px a side. `--preview [out] --cone` (MCP `preview: "cone"`) renders only the
layers the batch touched and what their look depends on — their groups, clip
bases and live-mask sources, and what is clipped to or masked by them —
decoding only their files; the report's `preview` then carries `scope:
"cone"` and `layers`, and the rest of the document is not in the picture (a
cone that covers every layer answers as the document). `dryRun` + `preview`
is *look before committing*: the pixels of
a batch that would take minutes to redo, before it lands. `--thumbs N` and
`--maps N` (MCP `thumbs`) cap the per-layer images (default 4 each, 0 =
none). Images are never replayed by `opId` — read the pixels again with
`compo_render`.

### Version 9 — Warp Text + faux decorations

`text.warp` bends the laid-out glyphs through one of Photoshop's fifteen
preset envelopes — `style` (arc, arcLower, arcUpper, arch, bulge,
shellLower, shellUpper, flag, wave, fish, rise, fisheye, inflate, squeeze,
twist) with `bend`/`hDistort`/`vDistort` in -100..100. Every style is the
identity at all-zero; the arc family stays circular in pixels. Warped
glyphs draw at their warped anchors rotated to the local tangent
(horizontal text only — path and 直排 text ignore the field).
`text.underline` / `text.strike` draw faux decoration lines with the
glyphs (following the warp when one is set). The editor's type tool
carries a 变形… dialog (live preview) and U/S̶ toggles; agents patch the
same fields through `updateLayer`. Files using these fields claim
`version: 9`.

### Version 10 — shape subpaths (path booleans) + document paths

`shape.subpaths` on a `path` layer and the top-level `paths` array (the
路径 panel's named doc-px paths) — see the two sections above for the exact
semantics. Both are additive; files using either claim `version: 10`
(the editor bumps on first boolean commit, and an `updateLayer` carrying
`shape.subpaths` bumps atomically with the patch).

### Version 8 — layer lock

`locked: true` on a layer is PS's 全部锁定 as a single boolean: an EDITOR
guard, not a compositor input — the render is identical either way. The
editor refuses painting (brush/eraser/stamp/gradient family), the type tool,
free transform, move-drag, arrow nudge and deletion while it is set;
visibility, stacking order, opacity/blend and rename stay free. The ops bind
the same way (the guard below): an op that would change a locked layer's
pixels, mask, placement or existence refuses unless it carries `force: true`;
properties stay free, so `updateLayer { id, patch: { locked: null } }`
clears it. Files using the field claim `version: 8`; the editor's lock
toggle bumps automatically.

### Provenance — who made what (additive, any version)

A layer can record who made it and who has written to it since, and a stroke
record can say who added it:

```jsonc
"madeBy": "owner",                   // "owner" | "agent" — who created the layer
"touchedBy": ["agent"],              // who else has written to its pixels or mask, in order
"strokes": [ { …, "by": "agent" } ]  // per record: who added that stroke
```

- **The editor** stamps `owner`: a layer created in the editor session is
  `madeBy: "owner"`, and a layer painted on there (pixels or mask) gets
  `"owner"` in `touchedBy`. A layer that was in the document when it loaded
  is left alone. The editor's own strokes are not `layer.strokes` records —
  those are the paint engine's, and the layer's pixels must be wholly their
  rasterization; they are session records (`src/paint/hand-strokes.ts`, one
  per stroke since 2026-11-30) and reach the manifest through a revision — so
  the layer is where its owner's work is marked.
- **The ops** stamp `agent`: a layer an op creates is `madeBy: "agent"`, a
  layer of someone else's that an op writes gets `"agent"` in `touchedBy`
  (the agent writing to its own layer is not recorded), and a stroke record
  an op adds (`strokePath { record }`, `addStrokes`, `setStrokes`,
  `planStrokes`) carries `by: "agent"` unless it already says who.
- A layer with no `madeBy` is **unattributed**: every layer of a document
  that predates the record, and anything written by hand or by an importer.
  It is not a claim — and it is not freedom either (below).

The fields are additive: the render is identical either way, a reader that
does not know them misrenders nothing, and a stamp never moves a document's
version (the `lockAlpha` and guides rule).

**The guard.** Every op passes `guard()` before it runs. A refusal fails the
batch — nothing is written — and its message names the layer, why it is
protected and the ways out. Two things are protected:

1. **A locked layer** refuses any op that would change its pixels, mask,
   placement or existence — every op, not the brush family alone.
2. **A layer that is the owner's, or may be** — `madeBy: "owner"`, an
   `"owner"` in `touchedBy`, a stroke record with `by: "owner"`, or no
   record at all — refuses to be **rewritten whole**:
   - removed: `removeLayer` — of a folder, over every layer inside it too
   - its pixels replaced: `replaceImage`, `importImage` over the file it
     sits on, `setLayerAnimation`
   - its mask swapped out or refined by rule: `setMask`, `clearMask`,
     `setMaskSource`, `pathToMask`, `applyImage`, `calculations`,
     `refineMask`
   - its stroke records replaced: `setStrokes`, an `updateLayer` patch that
     carries `strokes`
   - a pass run over all of it by parameter: `warp`, `contentAwareScale`,
     `contentAwareMove`, `frequencySeparate`, `cleanMatte`, `softenBoundary`,
     `applyLensProfile`

   Painting onto it is never refused: the brush ops, fills, `heal`,
   `convStrokes`, `liquify`, `puppetWarp`, `planStrokes` and the face ops add
   to a layer; they do not replace what is there. That is the difference
   between a rule and a stroke, and a rule is what has to ask. (An
   `updateLayer` patch that re-points `mask` at another file is free too —
   the old mask file stays on disk. A locked layer still refuses it.)

Changing the record of a protected layer — an `updateLayer` patch with
`madeBy` or `touchedBy` — is guarded the same way: the record is what
protects it.

`force: true` on the op is the batch saying the edit is meant. It is per op:
the next op on the same layer needs its own. An unattributed layer that is
really the agent's is released by recording that once —
`updateLayer { id, patch: { madeBy: "agent" }, force: true }`.

### Corrections and review marks (additive, any version)

Two document-level lists carry the owner's hand to the agent, and the
agent's answers back:

```jsonc
"revisions": [{
  "id": "r-1ca8a245", "name": "下颌与耳朵", "by": "owner", "at": 1764100000000,
  "note": "下颌线以我的手为准",
  "layer": "owner-fixes",                       // the layer whose pixels ARE the correction
  "strokes": [{ "kind": "density", "tool": "brush",        // every stroke of the hand is a record; kind says what painted it
                "points": [{ "x": 212.5, "y": 640, "pressure": 0.8 }], "size": 6, "hardness": 1, "opacity": 1, "color": [0, 0, 0],
                "target": "pixels", "space": "layer", "selection": false, "lockAlpha": false, "rendered": "cpu", "replay": "exact", "by": "owner" },
               { "brush": { "size": 6, "hardness": 1, "color": [0, 0, 0, 1] },   // no kind: the paint engine's own record (v13)
                "points": [{ "x": 212.5, "y": 640, "pressure": 0.8 }], "seed": 253814573, "by": "owner" }],
  "overlay": "images/revisions/r-1ca8a245.png", // the strokes drawn on the photo: what the agent READS
  "over": "photo-ref",
  "marks": ["k-2621d0a6"],                      // the open marks sent with it
  "read": { "by": "agent", "at": 1764100600000, "note": "照主人的线，规则不重画" }
}],
"marks": [{ "id": "k-2621d0a6", "rect": [20, 120, 180, 60], "text": "下颌线照这条画",
            "by": "owner", "at": 1764099900000, "layerId": "owner-fixes",
            "resolved": { "by": "agent", "at": 1764100600000, "note": "已按你的线接上" } }]
```

- A **revision** is a correction committed from the editor (图层 ›
  提交修正…): every stroke of the owner's hand on the layer as a record, a
  note, the marks sent with it, and an **overlay**, a document-sized PNG of
  the strokes on the photo (`over`), the backdrop dimmed so they stand out.
- A **stroke record** says which engine painted it and what replays it
  (`src/paint/hand-strokes.ts`; the loader refuses a record it cannot read,
  naming the field):
  - no `kind` — the paint engine's own record (v13): `brush`, `points`,
    `seed`. Replays exactly through the engine.
  - `"density"` — the shared density brush: the default brush and the eraser,
    the GPU engine included. What `strokePath { tool }` takes (`tool`,
    `points`, `size`, `hardness`, `opacity`, `color`) and `target`
    (`pixels` | `mask`), `space` (`layer` | `doc`), `selection`, `lockAlpha`,
    `rendered` (`cpu` | `gpu`), `replay` (`exact` | `approx` — the GPU route
    is f32 where the CPU is f64). Replays exactly through the density brush; a
    stroke painted inside a selection, only under the same one.
  - `"conv"` — blur, smudge, warp, dodge, burn, sponge: `tool`, `points`,
    `size`, `strength`, `replay: "exact"` — the v16 record; replays through
    `convStrokes`.
  - `"stamp"` — clone, heal, spot heal, colour replace, background eraser,
    pattern stamp, history brush: the path and the settings, `replay: "none"`
    and `why` — they read a source the record does not carry.
  Points are layer-local for pixels, in document space for a mask and for a
  stamp's; every record carries `by: "owner"`. A revision written before
  2026-11-30 holds the engine's records only and counts the rest in
  `unrecorded`.
- A **mark** is a region and a sentence from either hand; `resolved` closes
  it with what was done.
- Ids are unique across both lists. Nothing here is rendered, and a reader
  that does not know the lists misrenders nothing.
- **The unread rule.** While a revision has no `read`, an op that would
  rewrite a protected layer whole (the list above) is refused — `force` or
  not: a rule does not go over the owner's hand unseen. Reading carries it:
  `applyOps`' `read` option (`compo_apply`'s `read`, the CLI's
  `--read r1,r2`) records that the batch read the named revisions, before
  any op of the batch runs. `compo_revisions` (CLI `compo revisions`;
  `--strokes` for the records themselves) lists what waits — unread
  revisions first, with their notes and mark texts — sums each revision's
  strokes up in `hand` (how many, of what kind and tool, how many can be made
  again and why the rest cannot, where they lie), and returns each unread
  overlay as an image.
- Every apply report carries `review` while something waits:
  `{ unread: [{ id, name, layer, strokes, marks }], openMarks }`.
- In the editor the marks are drawn on the canvas and listed in the
  审阅标记 panel; marks and revisions merge item by item when both hands
  write them in one session.

### Path anchor `width` — PowerStroke 逐节点宽度 (additive, any version)

A `PathAnchor` may carry `width`: the px DIAMETER at that anchor for ribbon
rendering (T16, self-built — the executable spec has no vector width).
`paintPowerStroke { id, points | pathId, size?, color?, opacity? }` rasterizes
each polyline as a variable-width ribbon (`powerStrokeCoverage` in
`pathfill.ts`: the flatten CLOSES for fills, so the ribbon drops the closing
repeat; widths sit at evenly-indexed flattened vertices — exact for straight
segments, an approximation on subdivided curves; disc stamps at ¼ the local
diameter, budget-capped). The 描边路径 dialog's PowerStroke mode writes
widths onto the path's anchors (`存入路径`, one undo) and strokes through the
same rasterizer; the composite is identical either way, hence additive. Renders
through the layer's pixels only.

### `lockAlpha` — 锁定透明像素 (additive, any version)

`lockAlpha: true` on a layer (T14) is PS's transparency lock: painting
(brush/eraser strokes, fills, gradient, bucket) lands ONLY on pixels that
are already opaque (alpha > 0) — the composite is identical either way, so
like the guides it is additive and not gated on a version. Set/cleared
through `updateLayer { patch: { lockAlpha: … } }`; the editor's paint paths
and the paint ops (the legacy stroke family, `paintBucket`, and the native
v2 engine's atop composite) all gate on it.

## Versioning

Additive optional fields keep version 1. Semantic changes bump `version`;
readers reject newer versions loudly rather than misrender.

Provenance — `madeBy`, `touchedBy`, a stroke record's `by` — is additive by
this rule and takes no version: the render is identical either way, and a
reader that does not know the fields misrenders nothing. The ops stamp them
into a document of any version, so the version keeps saying what the
document needs.

- **v28** — `target: "mask"` on an engine record: the stroke painted a layer mask. A reader that ignored it would paint the stroke onto the layer's pixels, so a revision or a layer's `strokes` list that holds one (`strokePath { brush, target: "mask", record: true }`, `setStrokes`, `addStrokes`) takes the document to 28. Both validators accept one at 28 and refuse one below 28 in both revisions and `layer.strokes`.
- **v27** — `lockAlpha` and `selection` on a stroke record: what a v2 stroke was painted under. A reader that ignored them would replay the stroke unclipped and unlocked, so a record that carries either takes the document to 27 — onto a layer through `strokePath { brush, record: true }`, or into a revision — and both validators refuse them below 27.
- **v26** — `recipe.input` on a raster transform's recipe: the file the op read, its stamp and the layer's placement as it read it (see *What made a layer*). The six raster transforms take the document to 26 when they stamp one; the field is additive, and a reader that does not know it ignores it.
- **v25** — `kind: "solid"` layers: a flat colour as `solid.color` instead of a full-size PNG (see *Solid layers*). A reader that does not know the kind would drop the layer, so the version moves; `addLayer` and `toneBands` take the document to 25 when they make one. `recipe` is an additive field and takes no version of its own.
- **v24** — `layer.faceFit` `curtainInnerL` / `curtainInnerR`: the face contour per row, from the parse's skin-class span (with the soft-edge compensation) — the photo's own visible face, where the walk-based tables mixed curtain edge, crease and ear outer. The line art draws it; the raised tables serve the render. Written by `faceFit`; optional.
- **v23** — `layer.faceFit` `earBands.contour`: the parse mask's own ear segmentation, per row `[t, dxInner, dxOuter]` faceH fractions (dx from the face centre; dxInner = the cheek|ear crease — the separation line, dxOuter = the helix). The line art TRACES it (the measured ear, matching the photo — no parametric ear guesses) and the silhouette raise follows it row by row. Optional; written by `faceFit` when the parsing model served. 4..120 rows.
- **v22** — `layer.faceFit` `earBands.poke`: the measured visible-ear poke past the cheek line (faceH fraction, 0..0.12). The photo probe puts the visible ear at a 2-5px sliver while the trend heuristic opened 26-30px windows — the ear-window cut now caps its outer edge to the poke, the cheek→hair gap keeps its hair (the pale slab patches were the gap painted as skin). Written by `faceFit`; optional (older fits stay valid, the cap serves when present).
- **v21** — `layer.faceFit` per-side brow shapes: `browShape { left, right }` — `{ dx0, dx1, top, bot }` faceH fractions (dx from the face centre, dy from the hairline). The semantic mask's own brow span: the analytic band sat up to 9px inward of the real brows and one row short (the measured browL gap). The band shading and the brow hairs follow the measured box; analytic geometry serves when absent. Written by `faceFit` when the optional parsing model served (see v20).
- **v20** — `layer.faceParse`: the face-parsing label map — the
  19 semantic classes (skin, per-side ears, brows, eyes, nose, lips,
  hair, neck, cloth) of the photo layer as run-length pairs
  `{ W, H, rle: [count, class, …] }` summing to W*H. Written by
  `faceParse` (needs the face-parsing model
  `models/face-parse-r18.onnx`, CPU ~120 ms; tracked in the repo and
  bundled in the installer since 2026-11-28 — the error still carries the
  fetch one-liner for a checkout without it). Consumed by the
  measured upgrades (per-side ear bands, feature shapes). The loader
  validates shape and class range; shared core in
  `src/paint/face-parse-core.ts`.
- **v19** — `layer.faceFit` per-side ear bands: `earBands { left, right }`,
  each side `{ top, bot, earring } | null` (faceH fractions from the
  hairline). A photo may show BOTH ears — the old single band + side vote
  structurally missed symmetric ears (both visible = no cross-side
  asymmetry to trip `|sl − sr|`). Each side's band = the rows where the
  skin run pokes past its own least-squares cheek trend by >0.05·maxHalf;
  `earring` = lum-215+ pixels measured in the band's lower half (metal
  against the ear's 140-175) — the shading pass adds the specular stud.
  The window fade opens the FULL band (the old 0.35-start fade squashed a
  19px band into a 6px sliver and the ears vanished under the curtain);
  strands/locks/glints keep out of the windows. The legacy `earBand`
  stays for older readers (the taller side's band). All optional.
- **v18** — `layer.faceFit` per-side hair tables: `hairHalfL` / `hairHalfR`
  (same convention as `hairHalf`). The crown leans — a tilted head's dome
  tip sits off the face centre, and the symmetric table overshoots the
  leading shoulder into the photo's white. Crown rows (t < −0.24) are
  measured by a per-side centre-out walk (out from the darkest core pixel
  while the row stays hair, lum ≤ 200; the first sustained white run ≥205
  × 3px ends the side — the matte is not consulted: u2net smears the
  subject past the visible blur and the halo then anchors the edge); body
  rows repeat the symmetric matte∧darkness measure. All optional; absent =
  the symmetric table serves.
- **v17** — `layer.faceFit` per-side outlines + per-column hairline:
  `outlineL` / `outlineR` (the walk measured each side separately — the
  visible skin boundary is per-side; tables are clamped to ±0.02 of the
  symmetric jaw model because the soft jaw-to-hair boundary lets the walk
  overshoot into the curtain), and `hairlineCols` (the first sustained
  skin row per 3px column, faceH ratios spanning the fit width — the real
  fringe/part shape; the arch inversion of `outline` is the fallback).
  `faceHalfAt` and `hairlineYAt` consume the tables; all fields optional.
- **v16** — `layer.conv` (the convolution tools as persisted records): the
  layer's blur/smudge/warp/dodge/burn/sponge drags recorded as data —
  `{ kind: 'conv', tool, points: [{x, y, pressure}], size, strength,
  seed? }`, layer-local px. The layer PNG is the rasterization of the
  list: `convStrokes` appends + materializes immediately through the
  shared TS kernels (`src/paint/conv.ts`; smudge carries its colour
  buffer dab-to-dab, so records replay in list order), `softenBoundary`
  plans the records from a faceFit's measured silhouette tables. The
  editor's convolution tools append the same records (human→data).
- **v15** — `layer.faceFit` measured silhouette tables: the fit now carries
  THIS person's geometry, not the canon template's — `outline` (the face
  half-width profile, [t, half/maxHalf], t 0=hairline → 1=chin, measured
  per-row by the calibrated skin classifier walked out from the face centre
  with interior-feature bridging), `hairHalf` (the curtain silhouette,
  [t, half/faceH], crown −0.28 → box bottom, matte ∧ photo-darkness gated),
  `hairDens` (the curtain density per row — the see-through bottom wisps vs
  the solid mass), `earBand` ({ top, bot, side } — where the ear actually
  pokes past the face edge, and which side; `null` = no ear visible), and
  `paper` (the photo's own background tone). `faceRender`, `faceDetail`
  and `planStrokes` consume the tables; fits from older versions fall back
  to the canon tables. All fields optional — a v14 fit still loads.
- **v14** — `layer.faceFit` (the Genesis face line): the fitted parameters
  `faceFit` writes — palette (skin four-stop + hair three-stop, plus the
  measured crown stop in v15), the
  6px light-placement correction grid, the measured geometry (rows +
  per-eye offsets), and the 6px planning field. Written by `faceFit`;
  consumed by `faceRender` and `planStrokes`. Zero photo pixels —
  parameters only.
