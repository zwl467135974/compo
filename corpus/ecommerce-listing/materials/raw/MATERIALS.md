# MATERIALS — ecommerce-listing/raw 原始素材索引 / Raw materials index

逐文件登记:来源、授权、指纹、难度档。检索路径即固定方式(带参数的
CDN 直链)。新增素材必须先入此表再入任务卡。

Every file registered: source, license, fingerprint, difficulty tier. The
retrieval URL is the pinning mechanism (parameterized CDN links). A material
enters this index BEFORE it enters any task card.

| 文件 File | 尺寸 Size | 档 Tier | 授权 License | sha256 |
|---|---|---|---|---|
| watch-gray-bg.jpg | 1200×872 | **HARD**(was T1; run #2: band ≡ bg color, ML 返回碎片 — 笔工具领地) | unsplash | 4c249a0c…c7723283 |
| headphones-yellow-bg.jpg | 1200×800 | T1(带封闭孔洞,已过) | unsplash | 543341f8…de594c41 |
| sneaker-red-bg.jpg | 1200×800 | T1(红底红鞋,已过 — bg-clue 判定靠 tol 40 色差) | unsplash | 30fda6e4…7cec5ec4 |
| perfume-pink-bg.jpg | 1200×900 | T1(已过,对照案例) | unsplash | 364e2ff1…597a983 |
| sneaker-soft-bg.jpg | 1200×1500 | T2(已过;道具桃子触发 product/props 决策) | unsplash | 6e4a13e5…2e006a42 |
| sneaker-urban-bg.jpg | 1200×1500 | T3(**HARD**; run #6a: u2net 选中路缘石 — 杂乱场景主体歧义,需可提示抠图) | pexels | ff8e3d94…8b8dbe2a |
| display-multi-object.jpg | 1200×1800 | T3(已过 — 多物体产品组,bg-clue 豁免改判) | pexels | a990c2d2…b2bee6 |

完整 sha256(排序同上 / full hashes, same order):

```
4c249a0c359136679e0c454a308a1dc8403ed02918eac2c135efc6dac7723283
543341f84c460bdd13d266dcf85cb284bc010bce8d4c03372449dfd3de594c41
30fda6e4d61b2b659e4d81cb7d9882a1b48b91ac01571f58ae9ff0297cec5ec4
364e2ff186b0b924918b4e04610e8e731bab2b456cc67110a05e5c491597a983
6e4a13e5e302330976d7c2b8af448e42adffc7baa98ddf62489d98f02e006a42
ff8e3d9486cbec19191224d4021e67f5c339c5df360aa4f3d2ba4ae18b8dbe2a
a990c2d29d2bbe780ca2237dcc8a0536921782fd960cfa5bc8dffb652ab2bee6
```

## 来源 URL / Source URLs

```
watch-gray-bg.jpg        https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=1200&q=80&fm=jpg
headphones-yellow-bg.jpg https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=1200&q=80&fm=jpg
sneaker-red-bg.jpg       https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=1200&q=80&fm=jpg
perfume-pink-bg.jpg      https://images.unsplash.com/photo-1585386959984-a4155224a1ad?w=1200&q=80&fm=jpg
sneaker-soft-bg.jpg      https://images.unsplash.com/photo-1560343090-f0409e92791a?w=1200&q=80&fm=jpg
sneaker-urban-bg.jpg     https://www.pexels.com/photo/white-nike-sneaker-19777025/ (cdn: .../photos/19777025/pexels-photo-19777025.jpeg?auto=compress&cs=tinysrgb&w=1200)
display-multi-object.jpg https://www.pexels.com/photo/white-sneakers-with-perfume-and-jewelry-display-30005365/ (cdn: .../photos/30005365/pexels-photo-30005365.jpeg?auto=compress&cs=tinysrgb&w=1200)
```

## 难度档定义 / Tier definitions

- **T1 均匀纯色背景**——四角色一致,色彩分离明显;入门换白底。
- **T2 软渐变影棚背景**——浅色渐变,边缘对比弱一档。
- **T3 复杂场景**——街拍/多对象陈列;ML 抠图与手动路径的主战场。

## 授权说明 / Licensing notes

- **unsplash**:Unsplash License——免费商用、无需署名;不得作为图库
  独立转售。作为训练夹具随仓库分发不属于竞品式转售。
- **pexels**:Pexels License——同上(免费商用、无需署名、不得单独
  转售图库)。
- **注意**:仓库若转为公开,需复核这两类授权的分发条款;tutorial-
  derived 素材入库前必须逐个核对作者授权。
- 每次核对过的属性(尺寸/四角/均色)由引擎实测,记录于 2026-10-31
  的入库脚本输出,不靠目测。

## Reference deliverables 参照交付件 (2026-10-31)

`materials/reference/rembg/` — 7 张行业工具参照件(rembg/U²-Net,开源行业标准;
本地模型),每素材 transparent-ref.png + white-ref.jpg。用途:验收锚点(边缘
质量定标)+ 人审对比目标。授权:由原始素材派生,随素材同源。发现:rembg
同样保留封闭背景(U²-Net 系共性——孔洞清理确认为修边工序而非软件缺陷);
rembg 对 watch(低对比)成功抠出——HARD 素材回炉路径。
