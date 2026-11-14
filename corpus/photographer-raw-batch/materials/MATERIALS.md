# MATERIALS — photographer-raw-batch 素材登记

Per the corpus rules: every material registered (source, license label,
sha256).

## raw/ — real photographs from the web index (`web-reference`; source
URLs registered, watermark-free as published)

| file | shows | anchors | dims | source | fetched |
|---|---|---|---|---|---|
| raw-sky-clouds.webp | deep-blue sky with white clouds — luminance-BIMODAL (45.6% dark sky + 12% bright clouds; the blue reads luma-dark) | T01 flat-lift recipe + the bimodal lesson | 720×1280 (WebP mislabeled .jpg — renamed) | 观猹 (via image-search index) | 2026-11-14 |
| raw-portrait-window.jpg | dim indoor window portrait with autumn/snow background | T01 low-key lift-strength finding | 1280×1280 | Insta360 store (via image-search index) | 2026-11-14 |
| raw-lake-mountains.jpg | calm-bright turquoise lake with mountains (红动中国 watermark as-is) | T02 batch — the bright-calm tier | 700×1244 | 红动中国 (via image-search index) | 2026-11-14 |
| raw-sunset-stream.jpg | low-key warm sunset over a mountain stream | T02 batch — the low tier's warm member | 1500×2000 | 东方摄影 (via image-search index) | 2026-11-14 |

Source URLs:
- raw-sky-clouds.webp: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/3eb82fb41676.jpg
- raw-portrait-window.jpg: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/e0bac5c8d27c.jpg

## The development oracle

`camera-raw` rides **Photoshop's measured Camera Raw tables** (763 LUTs
bundled in-engine, © Wonder Assembly LLC via Compositor MIT) — the
industry oracle is bundled; the acceptance anchors on measured
directional deltas + clipping bounds + HF retention, calibrated per the
declared recipe intent.

sha256: see `SHA256SUMS`.
