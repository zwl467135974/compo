# 实战案例：roguelike-build 美术管线

[English](README.md) | 中文

compo 对真实游戏资产的首次实战检验——资产来自 `D:\work\roguelike-build`
（Phaser 3 roguelike）。按既定清单做了两个练习：序列帧组装与图标变体。
游戏仓库零改动；资产一律经 `addLayer.imageSource` 拷贝导入（遵守
AGENTS.md 规则 3）。

## A. 连击条带 QA 表 — `strip-spell_qi-seg0.compo`

复刻游戏组手工拼装的审查条带（`combo-strip-v3.png` 等）：取
`web/public/assets/characters/player/combo/spell_qi/` 的 seg0（侧面）18 帧，
每帧 256×256，拼成 4608×256。

```bash
node scripts/build-strip-ops.cjs <framesDir> seg0_ 18 > strip-ops.json
npx tsx src/cli.ts new cases/roguelike/strip-spell_qi-seg0.compo --width 4608 --height 256
npx tsx src/cli.ts apply  cases/roguelike/strip-spell_qi-seg0.compo cases/roguelike/strip-ops.json
npx tsx src/cli.ts render cases/roguelike/strip-spell_qi-seg0.compo -o cases/roguelike/strip-spell_qi-seg0.png
npx tsx cases/roguelike/scripts/strip-qa.ts  cases/roguelike/strip-spell_qi-seg0.compo 256 18
```

QA 输出（逐帧：覆盖率、内容边界、平均色）：

- 无空帧；覆盖率 15.0–17.6%，段内色彩漂移 < 2/255。
- **移交游戏组**：f00 的内容底边止于第 **247** 行，而 f01–f17 全部触底
  （第 255 行）。蓄力抬脚还是导出偏移——数字不判断意图，但这是他们手工条带
  做不出的逐帧检查。

## B. 精英徽章变体表 — `elite-variants.compo`

单一来源（`icons/elite/灼烧.png`，中文文件名——Windows 下导入、渲染均正常）
× 4 格，全部变化由**带蒙版的调整层**完成，不烘焙任何像素：

| 格子 | 图层栈（底→顶） | 平均 rgb（探针） | 说明 |
|------|-----------------|------------------|------|
| 0 原版 | 仅图像 | 144.8, 84.8, 36.7 | 与对照项目逐位一致 |
| 1 锁定 | hue-sat sat −100 · exposure −1.2（蒙版：cell1） | 39.4, 39.4, 39.4 | 纯灰，约暗 2.5 档 |
| 2 激活 | hue-sat sat +25 · exposure +0.35（蒙版：cell2） | 149.5, 103.0, 47.3 | 更亮更暖 |
| 3 过载 | hue-sat sat +60, light −10（蒙版：cell3） | 125.4, 60.0, 5.1 | 深饱和红 |

「过载」格是 apply → probe → adjust → probe 循环的实例：第一版
（`sat +50, light +10`）被漂白成 152.7, 97.6, 80.9——HSL 的 lightness 是提白
方向——一条只改 `adj_over_sat` 的 `updateLayer` 就修正了它，其他图层与已导入
像素毫发未动。

## 改变了引擎的发现（本次已修复）

1. **调整层抬高半透明像素的 alpha。** 旧实现用 source-over 把调整快照叠回，
   软边缘 alpha 变成 `a → a + a·(1−a/255)`——表现为覆盖率爬升（徽章格
   38.2% → 39.1%），违反 format.md「alpha 永不被触碰」。现改为 ImageData 内
   逐像素强度混合（`opacity × 蒙版 luma`）原地写回；alpha 精确保持。两个
   测试钉死该行为。
2. **transform 一旦出现就要求 x/y/width/height 全填**，逼 agent 先量出 PNG
   自然尺寸才能按自然尺寸摆位。现在全部字段可选（缺省 0 / 自然尺寸），与
   渲染器一直以来的行为一致。校验器、类型、format.md 同步对齐；新增测试。

两者都在实战中验证：修复后全部变体格回到恰好 38.2% 覆盖率，锁定格成为完美
灰色。

## 遗留发现（路线图候选）

- **像素按层导入。** `addLayer.imageSource` 每层拷贝一份——变体表里同一张
  4 KB 徽章存了 4 份；整流派条带项目会复制约 270 个帧文件（本次 18 帧
  580 KB）。候选：允许图层共享导入文件，或 `importOnce` op。
- **没有程序化像素。** 蒙版和任何纯色罩层必须由外部脚本生成
  （`scripts/make-cell-masks.cjs` 即替代方案）。候选：填充/形状图层，或合成
  蒙版的 op。
- **probe 每次渲染只收一个 region。** 逐格 QA 需要借引擎 API 一次渲染的
  `scripts/strip-qa.ts`。候选：多 region 探针（CLI + MCP）。
- **换图层的像素要付出 id。** `updateLayer` 拒绝 `imageFile`（设计如此），
  重导入即 remove + re-add、id 更换——纯内容变更却搅动稳定 id 契约。候选：
  保 id 的 `replaceImage` op。

## 文件

```
scripts/inventory-icons.cjs   图标树 ground truth（文件名、尺寸、大小）
scripts/build-strip-ops.cjs   帧目录 + 前缀 → 条带组装 ops 批次
scripts/strip-qa.ts           借引擎 API 做逐帧覆盖率/边界/均值 QA
scripts/make-cell-masks.cjs   调整层用的硬边单元格蒙版
*.compo/                      两个项目（自包含，像素已拷入）
*.png                         渲染产物
```
