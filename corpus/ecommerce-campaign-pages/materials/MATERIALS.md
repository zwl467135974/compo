# MATERIALS — ecommerce-campaign-pages 素材登记

Per the corpus rules: every material registered (source, license label,
sha256). Product cutouts reuse the listing direction's Doubao library
(registered there); festive elements are `self-made` (built by the
engine's own ops). This file registers the WEB REFERENCES (owner-set
2026-11-09: they commit to this private repo for cross-machine work).

## reference/web/ — `web-reference` (私有库内跨机使用，不得对外再分发)

| file | shows | anchors | dims | source | fetched |
|---|---|---|---|---|---|
| double11-red-longpage.jpg | 双11 red promo page top: gold banner lockup 双十一狂欢购 + red field + fan/cloud decorations + 直播间领红包 strip | T01 festive key + the red/gold language | 640×1386 | 美图设计室 (via image-search index) | 2026-11-09 |
| harmonyos-campaign-longpage.jpg | a REAL campaign long page: header KV + coupon/benefit rows (列表式权益楼层) | T02 coupons + T06 full-page assembly | 628×2937 | 中华网 (via image-search index) | 2026-11-09 |
| tmall-618-guobu-kv.jpg | the Tmall 618 KV poster: gold 3D type over a scene + benefit line + dates + channel badges | T01's lockup structure | 690×1227 | 4A广告网 (via image-search index) | 2026-11-09 |
| tmall-store-floors.png | a real Tmall store page: product floors with price tags, coupon rail, corner badges | T04 product floors | 744×1270 | 快科技 (via image-search index) | 2026-11-09 |

Source URLs (the search-index proxies; original publishers attributed
above — watermark-carrying images are kept AS-IS, watermark included:
they are references, never deliverable assets):

- double11-red-longpage.jpg: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/7025389885ae.jpg
- harmonyos-campaign-longpage.jpg: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/df4ece9bc80a.jpg
- tmall-618-guobu-kv.jpg: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/457e3f0bbf56.jpg
- tmall-store-floors.png: https://image-search-mcp-cn-beijing.oss-cn-beijing.aliyuncs.com/image-search-mcp/images-ppt/5179945e0644.png

sha256: see `SHA256SUMS` (regenerated on every materials change).

## tutorial/web/ — `tutorial-derived` (真实教程源，owner-set 2026-11-11：训练素材必须真实，不得自造)

The T02 element source: a REAL chinaz e-commerce coupon template
(电商优惠券模板PSD), downloaded without login, kept AS-IS for this private
repo's cross-machine work (never redistribute externally).

| file | shows | anchors | dims | source | fetched |
|---|---|---|---|---|---|
| coupon-psd-src.rar | the template's shipped archive (PSD + preview + site readme) | provenance kept verbatim | 1.9 MB | 站长素材 sc.chinaz.com #191025345362 | 2026-11-11 |
| zpsd1179.psd | the template source: 393 real-named layers, 18 coupon elements (6 styles × 3 values) — FAKE-LAYERED (all layer rects 0-area; pixels only in the composite; filed to ISSUES as material) | the element vocabulary (dashed borders, 抢 badges, threshold copy) | 1035×1551 | same | 2026-11-11 |
| coupon-composite.png | the PSD's flattened composite (the template's final result, full res) | T02's acceptance reference | 1035×1551 | derived from the PSD | 2026-11-11 |
| coupon-result-preview.jpg | the site's preview jpg (the same result, 600×899) | secondary reference | 600×899 | same | 2026-11-11 |
| elements/ (11 PNG + MANIFEST.json) | the segmented alpha elements: 6 ticket/marquee styles + the gold-pouch column + one decorative chain-blob (balloon/curtain/gift columns join via crossing strings — kept whole, recorded in the manifest) | T02 R1 compose rung | 150–260 px each | segmented from the composite (`T02-couponstrip/tools/segment-elements.mjs`) | 2026-11-11 |

Source URLs:
- detail page: https://m.sc.chinaz.com/psd/191025345362.html
- archive: https://downsc.chinaz.net/Files/DownLoad/psd1/201910/zpsd1179.rar
- preview: https://scpic.chinaz.net/Files/pic/psd1/201910/zpsd1179.jpg

License note: chinaz ships it as a free-download template with no
explicit license terms (the archive's 说明.htm is the site's redirect
boilerplate only). Held under the same discipline as `web-reference`:
private-repo use for corpus training, never redistributed.

sha256: see `SHA256SUMS` (regenerated on every materials change).
