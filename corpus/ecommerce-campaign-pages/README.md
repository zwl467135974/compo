# corpus/ecommerce-campaign-pages — 大促/活动页 (campaign pages)

Direction #2 of the [task-corpus campaign](../README.md), next in the
[occupation map](../../docs/occupation-map.md) row order (Group 1, row 2;
scale 4 × freq 3 × cov 4 → priority 48). Trains at the
[quality bar](../README.md): image-by-image owner gates, real
thresholds, the detail-preservation ladder, latest inputs, dated runs.

[English](README.md) | [中文](README.zh-CN.md)

## The work 工作内容

E-commerce campaign pages are the seasonal long pages behind 618 / 双11 /
年货节: a festive first-screen KV, coupon strips, category entrances,
product floors, countdowns — assembled from templated modules, re-skinned
per campaign at speed. The designer's PS surface: layer-style typography
(the 鎏金立体字 gold type), clipping-mask textures, shape-built elements
(tickets, bursts, ribbons), module templates with smart-object swaps, and
theme recolors across dozens of variants.

## Task inventory 任务清单 (serial, one to completion)

| # | task | the shape it proves | PS-feature set |
|---|---|---|---|
| T01 | 首屏 KV banner 首屏横幅 | the festive key: gold 3D type lockup (main title + dates + benefit line) over a festive gradient with a product hero | layer styles on type (gradient overlay/stroke/glow), clipping-mask texture, glow bursts |
| T02 | 优惠券条 coupon strip | ticket-shaped cards (满X减Y) with dashed borders, aligned row | shape tools, dashed strokes, grid alignment |
| T03 | 分类入口 category grid | 2×4 entrance tiles: icon/title/CTA consistent | template repetition, text slots |
| T04 | 商品楼层 product floor | product cards from cutouts: image + price tag + corner badge + CTA | smart-object-style module templating, badge shapes |
| T05 | 倒计时 countdown module | big digits + labels + bg panel, spec-declared slots | type at scale, digit styling |
| T06 | 整页组装 full-page assembly | the modules into one 750-wide long page with nav — module order/bands verified | module composition (the sidecar-spec pattern from listing-T05) |
| T07 | 主题换肤 theme variants | the same layout re-skinned: 618 red/gold ↔ 双11 purple/blue ↔ 年货节 red — layout identical, theme distinct | batch recolor ops, hue-targeted swaps |

watch out: watch/sneaker-urban from the listing direction's materials are
available as extra product cutouts if a task needs more SKUs.

## Materials plan 素材计划

- **Product cutouts**: reused from
  [ecommerce-listing](../ecommerce-listing/materials/reference/doubao/) —
  the same trade's real materials (registered there, sha256-pinned).
- **Festive elements**: SELF-MADE — gradients, glow bursts, ribbons,
  ticket/badge shapes built by the engine's own ops (license `self-made`).
- **Foil/metal textures**: self-made procedural (noise + gradient).
- **References**: real campaign pages found on the web land in
  `materials/reference/web/` as `web-reference` (owner-set 2026-11-09:
  they commit to this private repo — both machines work from them), each
  registered with its source URL in `materials/reference/web/MANIFEST.md`.
  Instruments calibrate to OUR declared specs; the references anchor the
  human gate.

## Spec digest 规范摘要 (the structural conventions)

- Mobile-first: 750px-wide wireless long pages dominate; PC 1920 headers
  exist for the store-decorators. T01–T07 target 750-wide.
- The visual language per platform season: 618 = red/gold; 双11 = purple
  or blue/gold; 年货节 = deep red/gold. Benefit lines are concrete
  (满300减50, 前N名赠礼) — never lorem.
- Gold type = gradient fill + darker stroke + glow; the lockup = main
  title + date line + benefit line, centered.
- Coupons: ticket silhouette, dashed divider, bold value, per-card CTA.
- Floors stack with 20–30px gaps on a page-level bg; module bands
  declared then verified (the sidecar-spec pattern).

## Acceptance instruments 验收器

Per task, in `accept/`: declared-spec verification (module bands, text
slots with ink+contrast, geometry) + color probes for the festive key +
the visual clauses from the [quality bar](../README.md) (image-by-image
vs the raw, real thresholds, undecidable exemptions recorded).

## Progress 进度

See [PROGRESS.md](PROGRESS.md). One task at a time, to completion
(the [working rules](../ecommerce-listing/PROGRESS.md)).
