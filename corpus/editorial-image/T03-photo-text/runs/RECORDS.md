# RECORDS — T03 图文版式 执行记录

## 2026-11-15 — run 1: **FAIL 4/7**（梯子第一级）

- 三个失败，三个根因，全是**声明与实现脱节**：
  1. `headline ink 0.0%` — gen 的 ops 组装里 headline 少传了 `y`
     （SPEC 里有，layer 里没有）→ 文字层落到了画布外；
  2. `body 2 ink 0.0%` — body 第 2 行 y=815，超出 800 画布（初版
     设计把 5 行内容塞进 580+220，版式本身就放不下）；
  3. `photo fingerprint Δ67.5` — gen 的 photoband 绘制带了一个多余
     的 `+30` 偏移（centering 数学残迹），与声明的 fit 映射不一致。
- run 1 的 verdict 归档于同一目录，被 run 2 的 PASS 工件覆盖；
  数字记录在此（Δ67.5 / 0.0% / 0.0%）。

## 2026-11-15 — run 2: **PASS 7/7**

- 修法：headline 补 `y`；版式重排（照片带 580→520，标题 555、正文
  645/690、署名 748，全部收进画布且互不重叠）；photoband 改为精确
  区域 `drawImage(img, x0, y0, W, BAND/s, 0, 0, W, BAND)`——零
  centering 数学，映射即声明。
- **仪器侧第二处根因**：fingerprint 首修后仍 Δ58.4 —— accept 的
  映射把 `y0` 也除了 scale（`(y0+page)/s`），而 photoband 实际取的
  是 `y0 + page/s`；60/0.75−60 = 20 行的系统性错位。源列扫描
  （page(400,250) 的真匹配在源行 392-394 = `60+250/0.75`）定位后
  修正为 `y0 + page/s`。**教训：fit 映射的语义（偏移在 scale 内
  还是外）必须两边同句写出，不能各自默写。**
- 终检 7/7 + 目检 PASS：黄昏天际线照片满幅居上，标题清晰，两行
  正文可读，署名条专业——图文版式的 wire-service 读感成立。

## The ladder 评级

- 图文版式：**PASS** — 照片为主体、文字为从属；标题/正文/署名
  三级字阶分明；指纹窗口把照片带的内容与位置钉在像素上。

## Lessons (standing practice)

- **ops 组装要用完整对象直传**（`textLayer(id, SPEC.headline)`），
  不要手工重抄字段——run 1 的 headline 丢 `y` 就是重抄漏项。
- **版式先做加法检查**：行数 × 行高 + 照片带 ≤ 画布，声明前先算，
  不要让仪器来发现出画。
- **映射公式两边同源**：gen 与 accept 的 fit 映射要么共享一个
  helper，要么在 SPEC 里写成语义注释互指。偏移在 scale 内/外
  的歧义值 20 行，肉眼对图看不出来，只有指纹能钉住。
