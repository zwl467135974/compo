# compo 路线图 —— Windows 版 Compositor

[English](ROADMAP.md) | 中文

**北极星：做一款功能完整、轻便、快速的 Windows 图像编辑器，操作习惯与
Photoshop 一致——即 Windows 版 Compositor。** 项目文件保持「开放目录、
agent 可直接编辑」的形态，但人类编辑是产品本体；agent 侧的优化放在最后。

## 2026-11-01 战役决策——Rust 引擎（所有者：时间不设限，"我要最好的"）

C1/C2 发布工程评审后与所有者定案（安装包已带模型 ✓，但 agent 面仍只
存在于仓库、GUI 推理还是 WASM 慢速档）。当时摆了三条路（node sidecar
约 270MB / 仅推理 Rust 约 200MB / 全原生重写约 170MB），所有者在
"时间问题我不在意，我要最好的"的前提下明确选择**全 Rust 引擎**——
去 node、单一原生核心的终局形态，尽管它是最长的路。

**"最好"的操作定义（非协商项）：Rust 引擎是"更好"，不是"另一种结果"。**
每一阶段必须先过 parity 门才开下一阶段——先对手工 fixture 像素级一致，
再对语料，再对 256 项测试的语义，再对 258 文件 PSD 神谕语料。Rust 跨门
之前 TS 引擎仍是产品；语料战役（Phase 1–3）在 TS 引擎上并行推进、
不受阻塞——任务卡、验收器、素材全部原样带进新引擎（壁垒是语料，
不是代码）。

阶段（每阶段带门；门是退出条件，不是愿望）：

- **R1——核心骨架**：Rust 工程 `engine-rs/`；manifest 加载/校验
  （格式 v10）+ 原子保存；PNG/JPEG 编解码；图像层的 flatten 走查
  （透明度/蒙版/正常混合）；像素级对拍器（`scripts/rust-parity.mjs`，
  双解码后比对——PNG 编码器字节级不同）。退出条件：手工 fixture
  过门，然后 `cases/parity-opaque.compo` + `demo/sunset.compo`。
- **R2——op 面**：全部 op 种类移植，以 TS 测试套为神谕（fixture 双
  引擎重放）。退出条件：每条 TS op 测试对 Rust 引擎全绿。
- **R3——ort crate 的 ML 抠图**：随包模型、原生推理；退出条件：
  cut-subject 与 TS 输出 IoU 1.0（手表 fixture 已证明 rembg 逐像素
  一致，同一标准）。
- **R4——特效/调整层/文字**：深水区（bevel Contour Range 语义、混合
  族、文字栅格）。退出条件：PSD 神谕残差不超过现有水平，零回退。
- **R5——PSD 导入**：258 文件语料即门。退出条件：同门下不低于 TS
  引擎的 222/258。
- **R6——切换**：CLI/安装包切原生二进制（安装包缩向 ~170MB，无
  node、无 JS 运行时）；编辑器保留 DOM UI、像素走原生引擎；WASM
  仅作无引擎时的回退。TS 引擎转冻结参照。
- **R7——放最后（所有者同日再排序）：PSD 神谕攻坚（222→258）与
  语料战役（Phase 1–3 试点）等产品完成后再启动。** R1–R6 的范围
  恰好等于当前能力、两个使用面（gui+cli）：PSD 导入按现有水平移植
  （战役中途不追神谕），移植期间不造任何新功能。
  "按当前已有能力下，完成出一个完美的产品。" 

## 2026-11-01 R1 收口 + R2 op 面——Rust 引擎战报

**R1（收口，b1d0814）：** 两个 parity 语料 0 delta。舍入模型实测并编码：
PNG 纹理 alpha 整数预乘（SkMulDiv255Round = (a·b+128)·257>>16）、paint
alpha 按 F32 精度字节化再调制、混合模式走 PM 整数内核、存储 ties-to-even
舍入、JS 强度混算是 f64。f32-vs-f64 的区分就是捕获的 44 通道类；两条
被否路径（PM-u8 累加器、spec 直色域式）已记录勿重试。

**R2（推进中，门全程绿）：** apply 命令 + op 面逐族移植，每族都过双引擎门
（scripts/rust-ops-parity.mjs——同批 op 双引擎执行，清单语义+键序相等 +
逐像素比对）：结构族、setMask 全族、strokePath 十工具、paintGradient、
cleanMatte、setLayerAnimation、setMaskSource、路径三 op、pathToMask
（钢笔填充核）、pathFromImage（裂纹点阵描摹）、warp（单应/折叠核）、
applyLensProfile（lensfun 库 JSON 嵌入）；重采样 Mitchell F32 管线——
上行精确 0 delta、下行 ±2 记录；变换层链接蒙版重采样到图层框。
检查点门况：两语料 0 delta；32-op 全族批次预算内（max 8/255）。

**R2 余量（下一批增量）：** heal（PatchMatch，1031 行——最大单体）、
GIF/16-bit staging、lensProfile 单 op 验证、椭圆 AA + 调制舍入收口
（证据已捕获）、预算归零冲刺。旋转重采样随变换增量。

## 2026-11-01 R2 关闭（逐字节精确）+ R3 关闭（掩码位级一致）—— 战报

**合成路径全面 0 差**（原预算 8）：Rust 累加器现在就是 Skia 的 premul-u8
存储，compose.ts 的每个 canvas 操作都映射到一个**实测的** u8 阶段函数
（canvas.data() 暴露原始存储）：P(c,a) 绘制/putImageData 预乘（两者相同）、
U getImageData 反预乘、U_enc 编码器反预乘、M/M_a globalAlpha 调制、
D div255(x·y)。srcover = M(k,s)+D(255−M_a,d)；screen = s+d−D(s,d)——
随机像素验证 0/4096（scripts/skia-compose-tables.mjs，Skia 升级时重测）。

**R1 以来的 downscale ±2 边界倒了**：用条带刀刃 fixture（随机内容碰不到
tie）暴力钉死了 bicubic 采样器——CubicResamplerMatrix 系数行 Horner-fma
求值、mad 坐标、P 纹素 ×1/255、fma 累加、clamp_gamut（颜色 ≤ 滤波后
alpha；负瓣在半透明像素上过冲）、以及存储是 v·255 **就近取整 tie 到偶数**
（cvtps2dq，与 getImageData 相同——'+0.5 截断'在每个精确 .5 上都是错的）。

**op 面完整且逐字节精确**：liquify 落地（位移场全部 14 个工具，8/8 笔画
组合 0 差）；此前的增量修掉了 heal（alpha 减半写回、算术 vs 逻辑右移、
f64 膜迭代——PatchMatch 全部 19 个阶段校验和一致）、brush/eraser（JS f64
语义）、blur/smudge（Float32Array 笔尖、f64 累加器）、V8 Math.hypot 移植
（朴素 sqrt(a²+b²) 在 ULP 级 38% 不一致）；ops 门现在逐图层**文件**比较
（渲染比较曾看不见被蒙版挡住的 127/255 heal 分歧——更正此前战报的
'零新增漂移'说法）。

**另发现并修复：Rust 渲染不认 layer.visible**（读的是不存在的 'hidden'
字段——隐藏图层被合成；由图层可见性渲染二分发现）。

门：render 7/7 fixture 0 差；ops 6/6 文件逐字节一致 + 渲染 0；lens 12/12；
渲染二分 6/6 可见性变体 0。

**R3（ML 抠图）关闭**：`compo-rs cut-subject` 通过 onnxruntime-node 自带的
**同一个 onnxruntime.dll**（ort crate，load-dynamic）跑内置模型——按构造
位级同核。raw 张量对比钉出两颗雷：ort 的 `Level3` 是 ORT_ENABLE_LAYOUT
（1.21+ 的新级别）而非 ALL——只有 ALL 跑 CPU NCHWc 布局变换，fp16 模型的
卷积求和依赖它；引导滤波 box_mean 的负窗口索引在 TS 里钳到 0（usize 转换
读了远端边缘——8140 个 refined 像素，IoU 0.9986 看不见但真实存在）。
门：u2netp / u2net / birefnet_lite × 两张图——六个掩码 0 差（IoU 1.000000）。
原生推理还快约 1.8×（u2net 721 vs 1278 ms）。

**仿射 + fill 增量（R2.14）之后的 R2 尾巴：** 旋转/翻转图层已走通用
仿射绘制（90° 与翻转精确；任意角度内部精确），`fill` 合成逐字节一致。
Rust 引擎与"完整当前能力"之间只剩三项：(1) **AAA 光栅化器移植**——Skia
的解析抗锯齿用定点累积直线边缘覆盖，结果比精确多边形面积系统性**低**
最多约 21/255（在纯色旋转矩形上实测）；同一个移植同时让旋转图层边缘和
椭圆填充（圆��曲线展平后 AAA）位级精确；(2) **GIF 暂存**——逐行移植
手写的 src/gif.ts 解码器（纯 TS，按构造精确）；(3) **JPEG imageSource**——
解码器对 Skia 的 libjpeg-turbo（islow IDCT + fancy 上采样）输出设门。


