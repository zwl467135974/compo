# The occupation map — v1 (2026-10-31)

[English](occupation-map.md) | [中文](occupation-map.zh-CN.md)

Phase 0 deliverable of the [task-corpus campaign](task-corpus-2026-10-31.md).
The index for all later research: **profession → position → direction**, each
direction scored for priority. Every score is a **hypothesis** — order-of-
magnitude first cuts for the per-direction deep studies (Phase 1) to confirm
or kill, not settled facts.

## How to read the scores

- **Scale (1–5)** — how many practitioners use PS in this direction.
  5 = millions; 4 = hundreds of thousands; 3 = tens of thousands;
  2 = thousands; 1 = a long tail.
- **Frequency (1–5)** — how often the work produces PS tasks. 5 = daily
  batch-scale; 3 = weekly; 1 = occasional.
- **Coverage (1–5)** — first cut of the share of this direction's task
  surface the compo v0.3.0 core already reaches. 5 = the surface is largely
  compositor/selection/color/batch ops we have; 1 = the surface lives in
  capability families we lack (e.g. brush engine depth).
- **Priority = scale × frequency × coverage.** The product (not the sum) so
  a zero anywhere is fatal: a huge user base we cannot serve, or a perfect
  match nobody needs, both score out.

## Market context (2025–2026, one paragraph)

Job-platform data shows AI pressure already reshaping the low end: Chinese
e-commerce 美工 postings down ~15–40% YoY, UI-design demand down sharply,
template tools (Canva, 稿定) absorbing the simplest tasks. This **supports
the campaign thesis**: the surviving differentiator is agent-native
execution — riding the automation wave these occupations are being pushed
toward, not fighting it. The map below scores the *work that remains*.

## Group 1 — Design professions

| Direction | What they do in PS | Scale | Freq | Cov | Priority |
|---|---|---|---|---|---|
| E-commerce — product listing (主图/详情页) | product cutout to white, shadow/reflection synthesis, detail callouts, long-page assembly, hundreds of SKUs | 5 | 5 | 4 | **100** |
| E-commerce — campaign pages (大促/活动页) | dense typographic long pages, festive keys, repeated module variants | 4 | 3 | 4 | 48 |
| E-commerce — paid ad creatives (直通车/推广图) | small canvases, subject extraction, price badges, A/B variants at speed | 4 | 5 | 4 | **80** |
| E-commerce — store decoration (店铺装修) | banners, section headers, module refresh | 3 | 3 | 4 | 36 |
| Marketing/visual design (运营视觉) | site banners, H5 headers, activity pages, heavy variant counts | 4 | 5 | 3 | 60 |
| App-store screenshots & release visuals | device frames, caption strips, localized variants ×N | 3 | 5 | 5 | **75** |
| Graphic design — print (海报/包装/画册) | CMYK builds, bleed/die lines, photo-heavy layouts, proofing | 3 | 3 | 4 | 36 |
| Graphic design — brand/VI | raster logo refinement, mockups, stationery | 2 | 2 | 3 | 12 |
| Advertising key visuals (KV) | multi-source composites, hero products, grade to brand | 3 | 2 | 3 | 18 |
| UI/UX — icons & asset production | icon polish, texture, marketing-page slices, @1x/2x/3x export | 3 | 4 | 3 | 36 |
| Illustration (CG/厚涂/commercial) | brush-first painting, layers of glazing, texture | 3 | 5 | 2 | 30 |
| Game art — textures | PBR albedo/roughness, tilable textures, trim sheets | 2 | 5 | 3 | 30 |
| Game art — UI | icon sets, HUD elements, 9-slice frames | 2 | 4 | 3 | 24 |
| Game art — concept/美宣 | matte painting, env/character concepts, promo key art | 2 | 3 | 2 | 12 |
| Archviz post (效果图后期) | entourage placement (trees/people/cars), atmosphere, analysis diagrams | 3 | 4 | 4 | 48 |
| Industrial design — render post | CMF boards, render cleanup, presentation layouts | 2 | 3 | 4 | 24 |

## Group 2 — Photography professions

| Direction | What they do in PS | Scale | Freq | Cov | Priority |
|---|---|---|---|---|---|
| Portrait retouch — wedding/studio volume (婚纱影楼) | batch skin work, liquify, tone unification, album spreads | 5 | 5 | 3 | **75** |
| Portrait retouch — fashion/editorial high-end | frequency separation, dodge&burn, color grade to reference | 3 | 4 | 3 | 36 |
| Portrait retouch — children/family | light skin work, scene fixes, speed | 3 | 4 | 3 | 36 |
| Product retouch (产品精修) | path-perfect cutouts, light/shadow reconstruction, reflections | 4 | 5 | 3 | 60 |
| General photographer — RAW & batch | ACR-style development, cull/crop/batch export, watermarking | 5 | 5 | 4 | **100** |
| Volume photo studios (证件照/量贩照相) | spec-crop, background swap, light face retouch, print tiling | 3 | 5 | 4 | **60** |

## Group 3 — Video-adjacent professions

| Direction | What they do in PS | Scale | Freq | Cov | Priority |
|---|---|---|---|---|---|
| Creator thumbnails/covers (自媒体封面) | subject cutout, bold text, high-variant iteration at speed | 5 | 5 | 4 | **100** |
| Storyboard/matte painting | frame cleanup, set extension, paint-over | 2 | 3 | 3 | 18 |
| VFX texture/roto prep | plates, cleanups, texture maps for comp | 2 | 4 | 3 | 24 |

## Group 4 — Content & operations professions

| Direction | What they do in PS | Scale | Freq | Cov | Priority |
|---|---|---|---|---|---|
| New-media ops (新媒体运营) | post covers, card-style image-text, marketing posters | 4 | 5 | 3 | 60 |
| Editorial image handling (图文编辑) | image normalization, crops by ratio, captioning plates | 3 | 4 | 4 | 48 |
| Educators/tutorial authors (PS 讲师) | demonstrating the craft itself — the task-mine generators | 2 | 5 | 4 | 40 |

## Group 5 — Technical & professional

| Direction | What they do in PS | Scale | Freq | Cov | Priority |
|---|---|---|---|---|---|
| Technical writing (技术文档/教程) | annotated screenshots, callouts, step plates | 3 | 4 | 5 | 60 |
| Frontend asset production | sprite sheets, EDM slices, icons, favicons | 2 | 2 | 4 | 16 |
| Prepress (印前) | imposition checks, ink/专色, PDF/X handoff | 2 | 4 | 4 | 32 |
| Scientific imaging (科研绘图) | figure plates, scale bars, annotation, pseudo-color | 3 | 3 | 4 | 36 |
| Textile/print pattern design | repeats, colorways, separation prep | 1 | 3 | 3 | 9 |
| Long-tail crafts (美甲/纹身/转印/爱好) | pattern mocks, client previews | 2 | 2 | 3 | 12 |

**Ethics flag — scientific imaging:** we assist layout, annotation and
figure assembly only; never data alteration (Western blots, gel bands). Task
cards in this direction carry an explicit image-integrity clause.

**Out of scope (no rows by design):** 3D sculpting (ZBrush), video editing
itself (PR/AE timelines), pure-vector identity work (Illustrator territory).

## Top of the map (priority ≥ 60)

| Rank | Direction | Priority | Why it matters to us |
|---|---|---|---|
| 1 | E-commerce — product listing | 100 | the largest structured block; cutout/shadow/batch = our core surface |
| 1 | General photographer — RAW & batch | 100 | camera-raw + batch pipeline already strong; huge population |
| 1 | Creator thumbnails/covers | 100 | speed-and-iteration game; the purest agent-shaped work |
| 4 | E-commerce — paid ad creatives | 80 | same machinery as listing, smaller canvas, more variants |
| 5 | Portrait retouch — wedding/studio | 75 | the craft-judgment stress test; forces acceptance instruments |
| 5 | App-store screenshots | 75 | fully covered surface today; a fast first win |
| 7 | Product retouch (tie) | 60 | path-perfect cutouts are a strength; light reconstruction to prove |
| 7 | Marketing/visual design (tie) | 60 | volume, variants, template discipline |
| 7 | Volume photo studios (tie) | 60 | fully standardized — natural agent territory |
| 7 | Technical writing (tie) | 60 | agent-native by nature; dogfooding case |

## Phase 1 pilot recommendation

Three pilots, chosen to span **three task shapes** (not just three high
scores — a pilot per shape teaches us a different part of the machine):

1. **E-commerce product listing** (volume pixel-ops shape) — cutout, shadow,
   callouts, batch across SKUs; RAW/batch folds in here (same machinery).
   Materials phase landed 2026-10-31:
   [corpus/ecommerce-listing/](../corpus/ecommerce-listing/README.md).
2. **Wedding/studio portrait retouch** (craft-judgment shape) — forces the
   acceptance-instrument problem to be solved for real; skin/liquify/tone.
3. **Creator thumbnails/covers** (composition-speed shape) — subject + text
   + variants; time-boxed iteration is the acceptance metric.

App-store screenshots is the designated **fast first win** whenever a
morale/demo artifact is needed: fully covered, fully standardized.

## What Phase 1 must produce per direction (the deep-study contract)

One document per direction: task inventory (from tutorial mining + job
postings + deliverable analysis), 5–10 seed task cards with materials and
acceptance instruments, first verified runs, and a revised row for this map.
The map is living: rows get re-scored, directions get added, v2 follows the
first pilot loop.

## Open items carried from the origin note

- Acceptance instruments for aesthetic deliverables (pilot 2 forces this).
- Corpus storage layout — proposal: `corpus/<direction>/<task>/` with
  materials + compo manifest fixtures + run records.
- Licensing labels per material source (CC0 / self-made / tutorial-derived).
- CJK typography depth — several high-scoring directions are text-heavy;
  type capability may be the real gating factor. Verify in pilot 3.
