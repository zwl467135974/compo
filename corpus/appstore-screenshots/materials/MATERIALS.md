# MATERIALS — appstore-screenshots 素材登记 (2026-11-14)

Selection discipline: real store artifacts + license-clean photo inputs;
stock-watermark previews and AI renders skipped.

## raw/ — the app-screenshot inputs (what the dev team hands the designer)

pexels sources rendered at the portrait store size via the imgix-style
crop params (`w=1242&h=2208&fit=crop`):

| file | source | license | note |
|---|---|---|---|
| raw-appshot-lake.jpg | https://www.pexels.com/photo/417074/ | pexels | Moraine Lake vertical crop 1242×2208 — the "photo app" content |
| raw-appshot-hikers.jpg | https://www.pexels.com/photo/1365425/ | pexels | ridge hikers vertical crop 1242×2208 — second screen's content |

## reference/ — REAL published App Store screenshots (acceptance references)

Fetched via the iTunes lookup API's mzstatic CDN, 1242×2208, 2026-11-14:

| file | app | archetype |
|---|---|---|
| ref-wechat-1.png | WeChat (id 414478124) | 品牌色径向渐变 + 白字品牌名/tagline + 全幅截图（自带状态栏，无外框） |
| ref-wechat-2.png | WeChat | 同系第二屏 |
| ref-netflix-1.jpg | Netflix (id 363590051) | 暗红渐变 + 全大写标语 + 圆角截图卡片居中 |

All `reference-only` (仅参照，不得二次分发). SHA256SUMS pins every file.
