# MATERIALS — creator-covers 素材登记 (2026-11-14)

Selection discipline: real photos only (no AI renders); stock-watermark
previews skipped (ISSUES #10 discipline). References are REAL published
covers (Bilibili popular feed via the official API, 2026-11-14) —
`reference-only` (仅参照，不得二次分发).

## raw/ — cover inputs (what a creator starts from)

| file | source | license | note |
|---|---|---|---|
| raw-portrait-woman.jpg | https://www.pexels.com/photo/774909/ (downloaded via images.pexels.com, w=1920) | pexels | smiling woman, clean white wall — subject-cutout input (1920×2880) |
| raw-mountain-lake.jpg | https://www.pexels.com/photo/417074/ (downloaded via images.pexels.com, w=1920) | pexels | Moraine Lake sunrise — full-bleed knowledge-cover input (1920×1293) |
| raw-still-hikers.jpg | https://www.pexels.com/photo/1365425/ (downloaded via images.pexels.com, w=1920) | pexels | hikers on a volcanic ridge — documentary "episode still" input for the 全幅剧照型 (1920×1280) |

## reference/ — real published covers (acceptance references)

All fetched from the Bilibili popular API (api.bilibili.com/x/web-interface/popular),
`i{0,1,2}.hdslb.com` CDN, 2026-11-14:

| file | video | UP | dims | archetype |
|---|---|---|---|---|
| ref-talkshow.jpg | 如果小时候幻想过的职业真的成真了？ | 李如儒也是李蠕蠕 | 1076×608 | 人像大字型：face-forward + 两行渐变大字 + 红色高亮条 |
| ref-game-walkthrough.jpg | 纯黑《影之刃零》逆天者全程无伤一镜到底攻略解说 第三期 | -纯黑- | 1621×912 | 全幅剧照型：full-bleed still + 半透明巨号「3」 + 书法字标题 |
| ref-knowledge-geo.jpg | 在这里，万亿吨水被强行灌进火山……【地理志】 | 芳斯塔芙 | 1146×644 | 知识区型：full-bleed + 标题锁定 |
| ref-gamepv.jpg | 《原神》剧情PV-「被赋予的慈爱」 | 原神 | 1920×1080 | 官方 PV 型：art lockup |

SHA256SUMS pins every file.
