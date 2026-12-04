# Photoshop to compo

| compo page | Photoshop | id |
|---|---|---|
| Adjustment layers | Same as Photoshop’s adjustment layers | adjustment-layer |
| The agent surface | Photoshop has no agent surface | agent-surface |
| Align and distribute | Same as Photoshop’s align/distribute | align-distribute |
| Multi-size export | Photoshop uses Export As or Image Processor | batch-export |
| Batch resize and watermark | Photoshop’s Image Processor plus an action | batch-resize |
| Clean up a portrait | Photoshop’s frequency separation and neutral-grey are more professional; we ship the tools, not a one-click action. | blemish-clean |
| Blend modes | 24 modes, covering Photoshop’s common set | blend-modes |
| Blur and smudge | Same as Photoshop’s blur and smudge tools | blur-smudge |
| Brush | Size, hardness and opacity as in Photoshop's brush; the default paint engine adds pressure size, flow, scatter, texture, smoothing, symmetry and presets. | brush |
| Camera Raw adjustments | Same as Photoshop’s Camera Raw filter | camera-raw |
| Batch edits: compo apply | Photoshop’s Actions and batch | cli-apply |
| Pipelines: compo batch | Photoshop’s Batch with an action | cli-batch |
| Measure: compo probe | Photoshop has no equivalent; this is the agent’s eyes and the basis of every verify in this manual. | cli-probe |
| Clipping mask | Same as Photoshop’s clipping mask. A layer taken or moved keeps the stack as Photoshop reads it; at rest the relation lives in clipTo, which updateLayer may point anywhere. | clipping-mask |
| Clone stamp | Same as Photoshop’s Clone Stamp | clone-stamp |
| Colour balance and photo filter | Same as Photoshop’s Colour Balance and Photo Filter | color-balance |
| Colour replacement tool | Same as Photoshop’s Colour Replacement tool | color-replace |
| Command palette | Same as Photoshop’s quick search (Shift+Shift) | command-palette |
| Concurrent edits: two hands, one document | Photoshop's external-change warning | concurrent-edits |
| Content-aware fill | Same as Photoshop’s Content-Aware Fill | content-aware-fill |
| Corrections: the owner's hand as a protocol | Photoshop has no counterpart: a correction is a conversation about pixels. Here the owner's hand arrives as data and a picture, and a rule cannot go over it unseen. | corrections |
| Crop and canvas size | Same as Photoshop’s crop and canvas size | crop-canvas |
| Curves and levels | Same as Photoshop’s curves and levels | curves-levels |
| Cut out a subject | Select Subject / Select and Mask | cut-subject |
| Fake depth of field | Photoshop uses Lens Blur with a depth map | depth-blur |
| Direct filter | Same as Photoshop’s Filter menu | direct-filter |
| Dodge and burn | Same as Photoshop’s Dodge and Burn | dodge-burn |
| Eraser | Same as Photoshop’s eraser | eraser |
| Export an image | Same as Photoshop’s Export As / Save As | export |
| Export PSD | Same as Photoshop’s Save As PSD | export-psd |
| Exposure | Same as Photoshop’s Exposure | exposure |
| Eyedropper and foreground/background colour | Same as Photoshop’s eyedropper | eyedropper-color |
| Face paint: fit a photo, paint the face | painting a portrait over a reference — the difference: the read is dense | face-paint |
| Feather and edge-aware feather | Same as Photoshop’s feather | feather |
| Strokes from a direction field | Photoshop has no stroke planner — its brushes follow the hand. Here the direction is measured on the picture's own pixels, and one seed plans the same strokes every time. | field-strokes |
| Fill with foreground or background | Same shortcuts as Photoshop | fill-color |
| Flip canvas | Same as Photoshop’s Image › Image Rotation › Flip Canvas | flip-canvas |
| Geometry correction | Same as Photoshop’s perspective correction | geometry |
| GIF animation delivery | Same as Photoshop’s Save for Web | gif-delivery |
| Gradient | Same as Photoshop’s gradient | gradient |
| Gradient map and black & white | Same as Photoshop’s Gradient Map and Black & White | gradient-map |
| Groups and ungrouping | Same as Photoshop’s groups | groups |
| Headless painting (blank layers, v2 brush, alpha-safe grain) | Photoshop painting | headless-painting |
| Healing brush | Same as Photoshop’s Healing Brush | healing-brush |
| History brush | Same as Photoshop’s History Brush | history-brush |
| History snapshots: a named state to come back to | Photoshop's history snapshots live in the session and are gone when the file closes. Here they live in the project folder, cost almost nothing to take, and survive a restart. | history-snapshots |
| Hue/saturation and vibrance | Same as Photoshop’s Hue/Saturation | hsl |
| Draw an icon shape | Same as Photoshop’s shape tools | icon-shape |
| Import images and replace pixels | Same as Photoshop’s Place and Replace Contents | image-import |
| Lasso and polygonal lasso | Same as Photoshop’s lasso group | lasso |
| Layer effects | Same as Photoshop’s layer styles | layer-effects |
| Opacity and fill opacity | Same as Photoshop’s opacity and fill | layer-properties |
| Layer stack: add, duplicate, delete, reorder | Same as Photoshop’s layer stack. A drag shows the line it lands on, Alt makes the drop a copy, an eye can be dragged, and selected rows drag and delete together | layer-stack |
| Lens distortion and vignetting | Same as Photoshop’s lens correction | lens-fix |
| Lens correction (lensfun) | Same as Photoshop’s lens correction | lens-profile |
| Liquify | Same as Photoshop’s liquify | liquify |
| Locks that bind, and who made a layer | Photoshop's layer lock | locks-provenance |
| Magic wand | Same as Photoshop’s wand | magic-wand |
| Marquee and elliptical marquee | Same as Photoshop’s marquee tools | marquee |
| Paint on a mask | Same as painting a mask in Photoshop | mask-paint |
| Refine a mask: refineMask | Photoshop's Select and Mask, Select › Modify and Select › Feather over a layer mask; the agent runs the same kernels as ops. | mask-refine |
| Fade with a mask | Same as a mask gradient in Photoshop | mask-soft-fade |
| Unlink and relink a mask | Same as Photoshop’s mask link | mask-unlink |
| Measure: statistics, profiles, a tracked line, a direction field | Photoshop's Histogram panel, the histogram behind Curves and Levels, and the Info panel; the agent gets the same numbers, plus scans the panels never had — profiles, a line tracked through the picture, a direction field. | measure |
| Merge down | Same as Photoshop’s merge down: the pair is composited on its own and the result replaces the lower layer. The difference: no “merge visible”. | merge-down |
| Move and free transform | Same as Photoshop’s move and free transform | move-transform |
| New, open, save | Photoshop’s document model, but the save unit is a project folder; a PSD is a single file. | new-open-save |
| Remove clutter | Same as Photoshop’s Content-Aware Fill | object-remove |
| Restore an old photo | Photoshop has Neural Filters’ Photo Restoration; we have no AI restoration — it is all manual. | old-photo |
| opId idempotency and status | Photoshop actions have no idempotency | opid-idempotency |
| Photo → painted portrait, as one batch | Photoshop has no such command — a photo becomes a painted portrait by hand, brush by brush, and a photo made "clearer" is sharpened, filtered pixels. Here the portrait is measured off the photo (its regions, its luminance and colour as low-pass fields, the flow of the hair, each eye column by column) and laid down as flat layers and strokes that each remember what made them; what the eye alone reads off one photo, the command is told. | painted-portrait |
| Pen-cut a product | Same as pen cutouts in Photoshop | path-cutout |
| Path selection and editing | Same as Photoshop’s path selection and direct selection | path-select |
| Path to mask | Photoshop takes three steps (path → selection → mask); we have one op, while the desktop still goes through the selection. | path-to-mask |
| Pen and paths | Same as Photoshop’s pen | pen-path |
| Fix building perspective | Same as Photoshop’s perspective crop and Upright | perspective-fix |
| Swap a portrait background, keep the hair | Select and Mask + background replacement | portrait-swap-bg |
| Poster title layout | Same as Photoshop’s type and warp | poster-title |
| Print delivery (CMYK) | Same as Photoshop’s Convert to Profile | print-cmyk |
| Product cutout on white | Photoshop goes Select Subject → Select and Mask → output mask; we skip a step but have no live edge preview. | product-cutout |
| Add a grounded shadow | Photoshop uses a Drop Shadow style or builds it by hand | product-shadow |
| Progressive blur | Photoshop uses Lens Blur or a third-party plugin for this; we have no equivalent one-shot filter. | progressive-blur |
| Project hygiene: the image files the manifest does not name | Photoshop's file holds everything in one document, so it has no orphan problem — and no way to see what a folder-based project is carrying. Here the listing is a command, on both surfaces. | project-hygiene |
| Scaffold an empty project (agent) | Photoshop’s New Document | project-scaffold |
| Take over a PSD | Same as Photoshop’s Open | psd-handoff |
| PSD/PSB import | Same as Photoshop’s Open | psd-import |
| Render, probe, correct | Photoshop has no programmable acceptance | qa-loop |
| Grade a RAW frame | Photoshop does it in one Camera Raw pass; we stack adjustment layers — revisitable, but without demosaic controls. | raw-grade |
| Recipes: what made a layer, and making it again | Photoshop does not remember what made a layer's pixels: a filter is applied and gone. Here the layer carries its recipe, and the batch that makes it again can be read back. | recipes |
| Redo | Same as Photoshop’s redo | redo |
| Remove subject | Photoshop does it in two steps (Select Subject, then Content-Aware Fill); we ship one command, and an agent composes `compo cut-subject` + `heal`. | remove-subject |
| Look before you judge: render views and the linked comparison | Photoshop's Navigator zoom, Alt+click solo, and the difference blend mode — in one call that answers with the picture; in the editor the comparison is linked to the canvas at the same zoom. | render-views |
| Select all and invert | Same as Photoshop’s Select All / Inverse | select-all |
| Selection to layer mask | Same as Photoshop’s “Add Layer Mask” | selection-to-mask |
| Selective colour | Same as Photoshop’s Selective Colour | selective-color |
| Shape tools | Same as Photoshop’s shape tools | shape-tools |
| Split toning | Photoshop uses Colour Balance plus Gradient Map | split-tone |
| Sponge tool (saturation) | Same as Photoshop’s Sponge | sponge |
| Spot healing | Same as Photoshop’s Spot Healing Brush | spot-heal |
| Sprite-sheet batch | Photoshop has no sprite-sheet concept | sprite-sheet |
| Type over a photo | Same as Photoshop’s type plus layer styles | text-on-photo |
| Warp text | Same as Photoshop’s warp text | text-warp |
| Tone bands: a region's tones as solid layers | Photoshop has the Solid Color fill layer and Posterize as two unrelated features, and neither remembers how it was made. Here a flat tone is a number in the manifest, and the banding writes layers that carry their own measurement. | tone-bands |
| Exact transform | Same as Photoshop’s transform numeric fields | transform-exact |
| Type | Same as Photoshop’s type tool | type |
| Align a button row | Same as Photoshop’s align/distribute | ui-button-set |
| Auto Upright | Same as Photoshop’s Upright | upright |
| Structure check: compo validate | Photoshop has no equivalent | validate |
| Grid, guides and soft proof | Same as Photoshop’s grid, guides and proof setup | view-aids |
| Zoom, hand and rotate view | Same as Photoshop’s zoom, hand and rotate view | view-navigate |
| Free transform and four-corner warp | Same as Photoshop’s free transform and warp | warp |
