# 绘画移植票据台账 —— 跨会话执行清单

[English](paint-port-checklist.md) | [中文](paint-port-checklist.zh-CN.md)

执行绘画程序（开发计划 Track B）的工作台账。每个会话——人或 agent——
先读本文件和最新 `git log`，取第一张 OPEN 票，按下方约定执行，并在同
一提交里更新本表。事实来源：[移植深研](photocraft-paint-study.zh-CN.md)
（移植什么、从哪移植、file:line）、[绘画方向](paint-direction.zh-CN.md)
（38 条需求）、[开发计划](dev-plan-2026-11-14.zh-CN.md)（阶段、闸门、决策）。

## 执行约定（每张票，无例外）

1. **先做状态发现**：`git log --oneline -8` + 本表。绝不臆测其他票的
   状态。
2. **先读规范文件**（`../photocraft-ref/crates/paint/src/`；.abr 用
   `crates/psd/src/abr.rs`）再动笔。忠实移植——公式、常量、默认值、
   实测表（保留其出处注释）。不加对 photocraft 的 Cargo 依赖；不凭
   印象改写。
3. **移植对应测试行**：把规范测试文件里映射的行重述为 compo 类型的
   Rust `#[cfg(test)]` 测试，加上深研点名的额外探针。`cargo test`
   全绿（新 + 旧）是每张票的闸门；触及共享面时 TypeScript 也必须绿
   （`npm run typecheck`、`npm test`）。
   **测试单独跑、确认 0 failed 之后再 stage 提交**——绝不把测试和
   提交串在同一条 shell 管道里（管道会吞退出码；T5 的首个提交就
   因此带了一个红探针、靠补丁修正，2026-11-14）。
4. **每票一提交**，用仓库的详报式提交信息：票号、落了什么、测试数、
   任何对规范的偏离及其理由。只本地提交，**不 push**。
5. **同一提交里更新本表**（状态 + 证据），双语文档同改。
6. **绝不**：改变 legacy `src/paint/stroke.ts` / `engine-rs/src/stroke.rs`
   语义（D2）；手改 `manifest.json`（只走 ops，AGENTS.md）；引入 GPU
   前置（永远 CPU 完备）；让引擎升级不带 UI affordance 也不标
   agent-only；留着红测试；碰 `materials/` 或语料钉。
7. **完成条件**（自动化的停止条件）：T22 + T23 CLOSED，每行都有着落
   （CLOSED 或 owner 可见的 DEFERRED），开发计划的旗舰闸门中无人值守
   可达的一半已演示（agent 重放逐位一致；人手卡标注 `owner gate
   pending`），台账已更新（ROADMAP 条目 + main-line-status）。然后
   停止并报告。

## 票据

| # | 票 | 内容 | 闸门（仪器） | 状态 | 证据 |
|---|---|---|---|---|---|
| T0 | D1 对照 engine-rs 形状复确认 | 单 crate、扁平模块、serde/serde_json 在；`paint/` 模块目录为家（psd/ 先例） | mod.rs 里的决定注记 | **CLOSED 2026-11-14** | paint/mod.rs 头注 |
| T1 | `rng` + `curve` | SplitMix64 rand01/rand_signed/hash2/streams/seed_from_bytes/DUAL_SEED_XOR；Fritsch–Carlson ResponseCurve（清洗、单调、求值、serde） | 6 测：确定性/均匀性、流独立、hash2 稳定、种子扩散、曲线单调+roundtrip、平台步形状 | **CLOSED 2026-11-14** | engine-rs/src/paint/{rng,curve}.rs |
| T2 | `tile` | GrayTile（u16、base64 serde）、StoredTile（key/preview/full、缺文件降级）、Mips 金字塔 + level_for + sample_clamped、PatternImage + 双线性 wrap（位稳定慢路径）、fast_floor；serde 开 `rc` feature 以支持 `Arc<GrayTile>` 字段（与规范同构） | 规范 tile.rs 内联行重述：floor 等价（±4000 分数 + 边界）、wrap 位一致（6 尺寸 × 敌意坐标）、克隆共享、base64 round-trip + 非法形态、tile serde round-trip + float 形态 + 溢出拒绝、preview 确定/8-bit 层级/坏 tile、stored-tile key 相等 + full 不序列化、mips 平均 + level_for + 钳制采样（u16 量化容差） | **CLOSED 2026-11-14** | engine-rs/src/paint/tile.rs（10 测全绿；穿过 BrushSettings 的克隆行与 Stored-as-TipShape serde 行随 T3） |
| T3 | `brush` 模型 + `presets` + `procedural` 笔尖 | BrushSettings 全树（Tip、ShapeDynamics、Scattering、Texture/MaskMode/Pattern、DualBrush、ColorDynamics、Transfer、Pose+PoseWire、Smoothing、分区锁、MixerSettings；serde camelCase 默认；bounded_for_render；picked_over；resize_with_dual_brush）；4 组预设；程序化笔尖/图案生成器 + 护栏；BlendMode 包装走 compo 自己的 manifest 词汇（blend::parse） | bounded/NaN 行、预设 round-trip + picked_over 锁、程序化确定性/无缝/笔尖有墨行 | **CLOSED 2026-11-14** | engine-rs/src/paint/{brush,mixer,presets,procedural}.rs — 16 测全绿，crate 全量 32/0：brush 模型行（规范默认 #11809/#11886、部分 JSON 落默认、bounded/NaN 含 infinite-size 落底 + infinity 留钳制、dual 比例 #4809、实测 Texture.level #3340、PoseWire 旧旗标迁移、picked_over 锁/工具态/护纹理、预设 captures、Stored-as-Sampled serde 两型、blend 词汇 + 拒绝、克隆共享笔尖 #4534）；presets 行（38 个内置预设、4 组按面板序连续、每组 ≥6、名称唯一、find 大小写不敏感、逐预设 JSON round-trip 含 base64 采样笔尖）；procedural 行（荒谬基元数经由 MAX_PRIMITIVES 4096 + MAX_TIP_WORK 2²⁷ 保持廉价、图案无缝/在域/确定 + noise 接缝 <0.08、9 种笔尖全部有墨、角落为 0）。我方探针行五处初判写错已按规范语义修正——记录在 T3a 证据里 |
| T4 | `dynamics` | Smoother（拉线 ≤100px、指数 16ms 子步追赶、catch-up-on-end、随缩放、姿势随位置走）、Pose 覆盖、PathWalker（距离/速度/喷枪/像素网格+补桥）、DabBuilder（完整传感器→参数映射含 Tilt Scale/Brush Projection/dynamic_color HSV）、DualBuilder、步数预算 | 流式分块不变性；衰减坡；倾斜/旋转驱动；种子确定性；预算封顶；喷枪速率行（点击 2 dab、默认 10/s）  | **CLOSED 2026-11-14** | engine-rs/src/paint/dynamics.rs（8 测全绿，crate 全量 40/0：walker 预算——超远段 2^20 封顶带 carry-over、全笔 2^21 总帽、速度间距荒谬时间戳即停；流式分块不变性 6 变体 × 分块 {1,7,1000} 对照缓冲 walk 含 dual dab；NaN opacity/flow/hardness/spacing 按默认作画且 bound 后有限、有限越界值不动；非有限毒点进不了平滑笔画；200 万步像素网格段可流式）。grid_center/grid_square 落在本文件（纯 grid_cell 辅助；规范把它们放 render.rs——位置已注明，公式逐字） |
| T5 | `render` coverage | CoverageMap 64×64 f32 tile + 脏集；积累 `nv = c + v·(ceil−c)` + 预乘本地通道色；TipProfile soft_exp + 实测 TIP_SHAPE 表；GeneralTip（圆快路径、旋转椭圆、采样 mip + 逐行区间、亚像素 4×4、noise、aliased 网格、湿边 depth 出参）；面积预算 2³¹ + clip + 跳过不中止 | 冻结标量 reference-oracle 行；coverage 对稠密 oracle；预算行（clip 位一致、dual 独立扣费）；TIP_SHAPE 实测 dab 行 | **CLOSED 2026-11-14（coverage 侧完整；合成随 T6 落地，缓存 T8，footprint T9）**（实测 TIP_SHAPE 表 + TipProfile/soft_exp + tip_shape/tip_reach/half_coverage_radius/dab_coverage + 笔画级入口 dabs()/smooth()；5 测全绿，crate 全量 45/0：dab 间距 ~101@1px + 11@满间距、coverage 轮廓行、实测表插值行含硬度 0 纯高斯 + 硬度 1 边缘护栏 + 小笔尖 1/4 像素边缘 + reach/半覆盖轮廓一致性、压力改尺寸、平滑保端点）。余：StrokeRenderer 合成+live（需要 compo 表面/格式抽象）、mip/图案缓存（T8）、footprint（T9）。第 2 片 2026-11-14 落地：CoverageMap（64×64 f32 tile、打包键、积累 c←c+v·(ceil−c) + 预乘逐 dab 色 + 湿边 depth 取 max、脏集、union_max、finished_subset）、DabValues、BrushContext（直构 mips——LRU 在 T8——、烘焙程序化纹理、texture_at 双线性 wrap）、dab_rect + sampled_extent、mask_combine + texture_combine（PS 实测 #3340 各式含 Height 1/255 步进 + HEIGHT_REACH 12）、wet_factor、dither8、预算 admit + MAX_STROKE_DAB_AREA 2^31 + with_clip + with_dab_area_budget、StrokeRenderer push/finish/raster_pending/coverage_at/in/dense/touches/mark_dirty/take_dirty_rect/tail_preview/tail_dabs/record_dabs、rasterize_round + RoundTip、GeneralTip（sampled_run 仿射行区间 + to_tip 投影/旋转/翻转 + block/ 小笔尖 4×4 亚像素 / 计算 / mip 分支 + noise + 逐 dab 纹理 + 湿边）、paint::mod 增 Rect。20 测全绿（crate 全量 65/0）：稠密像素 oracle + 串行路径位一致（6 个敌意 dab 矩形含负 tile 边 + 全零 tile 跳过），打包键 ±i32::MAX round-trip，稀疏大足迹只分配非零 tile，texture_at 缩放 4 双线性对 texel，clip 行（远 dab 跳过且 clip 内位一致、跨界 dab 完整、500px/1%/2e6px 保持廉价、预算停而不停计数 + 拒绝后不增长、dual 独立扣费 + 分块不变、日常笔画 <25% 预算），冻结标量 oracle 行（计算笔尖 ×7 硬度 ×7 半径 ×4 圆度 ×5 alpha 逐位一致、圆无视旋转、椭圆+投影、角落 dab 保画布外覆盖、特性 dab 矩阵 + 非有限 alpha/angle/radius/roundness/hardness、像素/浮点边界含 2^24、缓存 profile 公共 coverage 边界、空矩形 + NaN dab 存活）。偏离（行为中性，已记录）：T19 前纯串行（规范钉死串行==并行位值；其两条并行 oracle 行届时补回）、T8 前直构 mips/烘焙图案（规范钉死缓存==非缓存位值）、std HashMap（所有消费者排序/清空/聚合） | — |
| T6 | `StrokeRenderer` 合成 + live | 每脏 tile 合成（笔画级遮罩：dual mask_combine、texture_combine PS 实测模式、wet_factor；选区 ×、dissolve 哈希、erase/behind/锁定透明、逐 dab 颜色 ÷coverage、dither8、混合经 engine-rs blend.rs 27 模式表）；live API（push/finish、composite_live damage+尾巴、tail_preview、union_max pass） | 跨深度/模式合成行；live==finish 位一致；union 重叠单不透明度行；并行==串行 | **核心 CLOSED 2026-11-14 —— RGBA8 合成半边落地；规范 brush_tests 表（约百行）随后续票逐行吸收** | engine-rs/src/paint/{render.rs 合成半边, surface.rs, blend32.rs} + render/composite_tests.rs（13 测，crate 全量 78/0）：Surface RGBA8（区域读写钳到界内——绘画平面延伸到文档外；house ties_even_u8 量化）、GraySelection、blend32（compo 27 式 f32 直 RGBA：W3C 可分离表 + PS SoftLight #8804 + 非可分离 set-lum/clip-color + composite/composite_atop）、over_rgba（#5783 atop）、composite（每脏 tile、笔画级遮罩、dissolve=hash2<k、erase、behind、锁定透明、逐 dab 色 ÷coverage、BATCH 256 + RegionPool、dither8 除 aliased）、composite_live（尾巴重绘 vs pre 复制）、composite_union/_many/_live + UnionLive、render_stroke(_clipped)/apply_stroke；测试行：实线、重叠浓度上限、选区限制、橡皮、锁定透明 ×2、不透明底上非 Normal、RGBA8 白笔画、aliased 半透明=单一平色（无抖动颗粒）、逐 dab 色沿笔画不同、湿边使内部比无湿边暗、apply_stroke == render_stroke。规范的多深度合成行 DEFERRED（compo 无多深度绘画标的——dev-plan §5）；T5 的纯串行与无缓存偏离继续有效 | — |
| T7 | `symmetry` + `outline` | 4 种镜像模式（保姿势 pass、Dual=3、轴裁剪）；光标笔尖轮廓（50% 轮廓、采样笔尖 marching squares） | symmetry 行；outline 行 | **CLOSED 2026-11-14** | engine-rs/src/paint/{symmetry,outline}.rs（5 测全绿，crate 全量 82/0）：symmetry——三种单轴模式绕中心反射且数位笔数据随行（压力/倾斜随反射），Dual=3 pass（双镜像+中心对称），旋转轴在矩形上裁剪含半像素中心，敌意中心/旋转拒绝，轴在文档外=无段；outline——圆笔尖 normal 光标落在半覆盖轮廓上（硬度 0..1 全档含旋转/圆度，#2744 纯圆匹配），full 光标达全半径，采样笔尖描 50% 轮廓在笔尖方内（双线性重采样 ~2× ≤160px → marching squares → 拼环 → 鞋带面积过滤 → Douglas-Peucker 压到 512 点预算），空白笔尖与敌意设置返回 None。径向/曼陀罗对称仍是 DEFERRED 自建项（规范只有镜像轴） | — |
| T8 | `mip_cache` + `pattern_cache` | 进程级 LRU（字节 + 条目双上限、身份键、毒锁恢复）；pattern key 覆盖 levels | 缓存行（复用/失效/LRU/缓存与否位一致） | **CLOSED 2026-11-14** | engine-rs/src/paint/{mip_cache,pattern_cache}.rs 逐字移植（10 测全绿，crate 全量 92/0），BrushContext::new 已接线（T5 的直构偏离解除）：mip 缓存——弱键跟随不可变采样分配（CoW 编辑与 stored 笔尖加载即失效），LRU 256 MiB + 64 条双限，死源清退，超大/非法笔尖绕过不驱逐，purge 释放保留而活动笔画凭 Arc 继续，毒锁恢复，并发 miss 只发布一个 Arc；图案缓存——4 条/16 MiB LRU，键 (style, size, seed, level bits——等值 level 共享)，超大条目不入缓存；mip 渲染侧（缓存==非缓存位一致）由 T5 自己的 reference 行钉住——这些行现在就跑在缓存上 | — |
| T9 | `retouch` + `mixer`（先 RGB） | 两种笔画形态（积累再合成 / 顺序 dab + mix_back 预乘）；涂抹携带缓冲 + 指纹涂色 + 混合模式涂抹；混色笔 reservoir/pickup/wet/mix/load + 空间载荷 + 耗尽 | 涂抹行（透明无黑边 #207、携带、模式）；混色行（干笔、拾取拖色、空层点击、Flow 50=一半）；预算拒绝 | **CLOSED 2026-11-14** | engine-rs/src/paint/{retouch.rs, mixer.rs} + render.rs 恢复 footprint（21 测全绿，crate 全量 113/0）：retouch——Region/Footprint/stroke_coverage(_within)/apply_coverage（Normal 走 over_rgba，非 Normal 走 blend32 atop/composite，透明源先跳过），apply_dab_stroke（稠密工作副本 + halo + 读之前预算拒绝：4 GiB / 3 平面，远距 dab 的 1.6 Gpx 矩形不回调即拒），mix_back（未触像素逐位保留、alpha 变化时预乘混 #207）、mix_premultiplied、Smudge（携带缓冲 + 界外钳制启动拾取 + 行连续重拾取、指纹涂色、预乘携带使透明永不拖黑、Painting Mode #12959 经笔画前 origin 单元 + blend_rgb），测试：coverage 对 apply 边界、全硬度逐位拷贝、锁定 atop #5783、透明源 6 模式不动未触像素、远距 dab 拒绝、顺序执行 + 选区、涂抹拖色/指纹/无黑边 #207/零通道、涂抹 == 逐像素参考逐位一致（3 路径 × 指纹开关）、选区行 == 逐像素采样（mix_back + apply_coverage）、预乘混行、footprint 在 reach 内；mixer——MixerState（load/load_sampled/clean/holds_sample/begin_stroke/end_stroke 含 spatial 穿越清理、next_load）、load_at（跟姿势的空间采样）、apply_mixer_stroke/dab/dab_region（按 alpha 加权画布采样、PICKUP_RATE 0.25、wr/wp 权重、耗尽 0.08·(1−load)、逐像素空间 load_at、#11944 空层不稀释）、测试：低 load 干涸/满 load 不、湿笔拾取拖色、干净笔只铺画布色、换色自动装载 + 自动清理/装载矩阵、spatial 独立服从清理/装载、reloadAfterStroke 别名、干空笔不画、Transfer 湿度逐 dab 缩放拾取、#11944 实测行（空层湿点击=全强度、中心 251、Flow 50=126=一半、任意 Mix；有色层湿点击混入不透明）。RGBA8 偏离沿 T6；规范的多深度 retouch/mixer 行同由 DEFERRED 注记覆盖 | — |
| T10 | op 面 + **格式 v13（笔画即数据）** | strokePath v2 原生（点带 pressure/tiltX/tiltY/rotation/wheel/timeMs；笔刷规格深合并；seed 协议；LiveCommit 语义 headless），TS ops.ts 对 dynamics 规格响亮拒绝；绘画层携带 `strokes` 记录（格式版本 bump + docs/format.md 双语 + loader 校验 + 人手笔画可导出） | op 探针（固定合成笔画 → 探针宽/流量曲线）；跨分块重放位一致；TS 拒绝信息测试；格式文档评审 | **进行中 —— 第 1 切片 2026-11-14 落地**（原生 strokePath v2 + 格式 v13 + TS 闸门）：engine-rs/src/paint_v2.rs —— op 核心（parse_points 带数位笔通道 + 校验、seed 协议 = 参数或 hash(points)、stroke_v2_core 经 StrokeRenderer::composite 落 RGBA8 表面）+ 7 探针测试（压力加宽墨迹——第 1 条的探针、流量越过单 dab 积累且 opacity 封顶、重放跨分块 {1,3,7,1000} 位一致、seed 改变散布/无 seed 确定/协议解析、选区逐像素闸、parse 校验矩阵含非有限与越界、记录 round-trip）；apply.rs —— strokePath 遇 `brush` 对象即路由 v2（仅 pixels、discrete 拒绝、doc→local 映射与 size÷scale 与 legacy 共享、选区 → GraySelection 闸、`record: true` 追加笔画记录 + 版本 bump 13；legacy SKIA 边界表跳过——D1 原生引擎权威）；validate.rs —— 版本 1..13 + 逐层 `strokes` 形状校验（brush 反序列化到 BrushSettings、points 矩阵、seed u64）；TS —— FORMAT_VERSION 13 + Manifest 联合 + loader 门 1..13 + 逐层 strokes 形状校验 + Layer.strokes 字段 + strokePath 响亮拒绝（点名原生引擎 + v2）及测试行（拒绝信息、v13 可载、坏记录报告）；format.md + 中文 —— v13 节（strokes-as-data、引擎分家 D1/D2、op 面）。npm test 全量绿（161+9+2+4+6+12+… 全 0 failed），cargo 121/0。| **核心 CLOSED 2026-11-14 —— 第 2 切片同日落地**（双引擎 setStrokes/exportStrokes op + 测试；CLI 端到端重放探针与 brush_tests 全表吸收为余项，后者按持续验收跟踪）：第 2 切片 —— 原生 apply.rs `setStrokes`（整块替换：仅图像层、锁定拒绝、≤1 万条、brush 反序列化到 BrushSettings、points 需 x/y、seed u64、版本 bump 13；null 剥离）与 `exportStrokes`（写 `{format: compo-strokes, version: 1, layerId, strokes}` JSON，原生写文件）；TS ops.ts `setStrokes`（存储 + 校验 + bump 13；按引擎分家只存储——渲染仅原生）与 `exportStrokes`（拒绝并点名原生 CLI/MCP）；Op 联合扩两条；测试行：存储+bump+null 剥离+拒绝。| — |
| T11 | 编辑器 wasm 壳 | `paint/` 编到 wasm（串行路径），worker 集成，live 笔画：喂点 → 脏 tile → putImageData；消灭每 move 全栈 recompose | | wasm/native 位一致 0-delta harness；首 stamp 延迟 ≤ 预算（先测后设）；parity 语料位稳定 | **进行中 —— 第 1 切片 2026-11-14 落地**（wasm 构建 + 壳 ABI + parity 门，全绿）：wasm32-unknown-unknown 目标已装；`paint_shared.rs` 抽取（实测 SKIA 字节表 + sk_p/u/m/ma/d + store255_rne + ties_even 量化——两个 crate 根逐字共享，原生与 wasm 量化逐位一致）；`paint/op_core.rs` 抽取（parse_points/resolve_seed/stroke_core/stroke_record——同一条确定性 walk 由原生 op 胶水、wasm 壳、探针三方共享）；`wasm_lib.rs` cdylib 无 bindgen ABI （wasm_abi_version / wasm_alloc / wasm_free / wasm_stroke_safe——panic 捕获 → -1，damage 打包进 i64）；Cargo.toml 按目标门控原生栈（png/flate2/ctrlc/jpeg-encoder/miniz_oxide/windows/ort 均为 cfg(not(wasm32))——wasm 构建只编译绘画引擎，符合 CPU 完备底线）；产物：`target/wasm32-unknown-unknown/release/compo_paint_wasm.wasm`（471 KB）+ 主机 release 二进制不变；**T11 闸门绿：wasm vs 原生解码像素差 0/80000**（压力坡笔画，`scratch/t11-wasm-native-parity.ts`），wasm 壳探针（abi 版本/alloc/free/damage 矩形/经 ABI 的压力加宽墨迹）在 Node 全过（`scratch/t11-wasm-shell-test.mjs`——调用后须刷新内存视图：Rust 分配器可能在笔画中途增长 wasm 内存）。| **进行中 —— 第 2 切片 2026-11-14 落地**（编辑器加载器 + 经 TS 验收测试的整条链）：`editor/src/paint-engine.ts` —— loadPaintEngine(url | bytes)（防御性 Buffer 切片、SAB 类型 memory）、固定 RGBA8 缓冲上的 PaintSession，`bytes` 用 getter 视图（每次访问重建：Rust 分配器可能在笔画中途增长 wasm 内存、detach 旧视图——重塑 API 的教训），stroke() 转换 i64 ABI（BigInt → damage），坏 brush 规格响亮失败（wasm 壳现在拒绝而不是用默认笔刷涂墨）；vite mlAssets 路由 dev 提供 `/assets/compo-paint.wasm`、build 拷进 gui/（与 ML 模型同一打包模式，无运行时下载）；`test/paint-engine.test.ts`（5 测，进 npm 链）——产物存在、abi 暴露、经封装的压力坡、释放会话抛错、坏 brush 规格浮现；npm test 全量绿；typecheck 绿。**延迟已实测（2026-11-14，`scripts/paint-latency-probe.mjs`）**：12 MP 画布、300 px 软笔——冷首 stamp 61.6 ms（一次性预热），暖 p50 14.7 / p95 15.2 / max 16.7 ms；暂行预算：暖 p95 ≤ 20 ms、冷 ≤ 100 ms（编辑器接线落地后收紧）。余（第 3 切片）：把会话接进笔刷工具（选项栏 v2 笔刷 → 图层栅格上的会话 → damage → 经现有 paint-tile 路径提交）、recompose 消除、首 stamp 延迟测量 + 预算、worker 卸载（延至 T19，除非延迟要求） | — |
| T12 | 编辑器动力学 UI + 笔画导出 | 选项栏逐通道开关 + 曲线编辑器（压力/速度/倾斜 → 粗细/流量/浓度）、出锋、笔尖选择（图片/纹理/双重）、间距/散布/圆度/方向、流量字段（GUI 文案修复搭这班车）、预设入门面板；笔画导出（第 37 条人手→数据） | 每个引擎字段手工可达（affordance 规则）；设备矩阵：Wacom/绘王/XP-Pen × Windows Ink，脚本化快笔丢点 = 0 | OPEN | — |
| T13 | P2 批 A | 防抖 UI 三档（原始/指数/拉线 + One-Euro 选项）、对称 UI 叠加 + op、**视图翻转**（视口镜像、文档不动——Track D 提前）、透视助手一/二/三点 + 吸附 + op | 合成抖动的防抖残幅探针；径向落地时的对称探针；翻转=文档字节不变探针；网格吸附探针 | OPEN | — |
| T14 | P2 批 B | 油漆桶（容差、间隙闭合、取样图层/拼合、扩展像素）、套索一手势填充、锁定透明像素、快速蒙版 | 缺口夹具探针；填充对选区探针；锁透明探针；快速蒙版绘画探针 | OPEN | — |
| T15 | P2 批 C | HSV 轮/三角拾色器、最近用色、v12 色板之上的调色盘区、悬浮参考窗（置顶、吸色） | 拾色器 round-trip 探针；参考窗吸色探针 | OPEN | — |
| T16 | 矢量宽度 | 形状图层 PowerStroke 逐节点宽度（Inkscape LPE 作 UX 规范；经 pathfill 覆盖核 splat）、按交点擦除、直线工具角度吸附 | 宽度手柄探针；交点擦除探针；吸附探针 | OPEN | — |
| T17 | P3 批 A | 混色笔 UI（load/clean/wet/mix/flow）、湿边控制、逐笔画画布纹理通道 | 混色状态 round-trip；纹理调制探针 | OPEN | — |
| T18 | P3 批 B | 预设库 UI（分组/搜索/收藏）+ `.abr` 导入（采样笔尖 → 计算 → 纹理/双重 descriptor） | 本机真实 PS 笔刷集解析；CC0 集；笔尖渲染；writer 落地后的 round-trip | OPEN | — |
| T19 | 性能程序 | mip 缓存笔尖、对数空间间距选项、scalloping 修正、8K+300px 预算（T11 落地后实测设标） | dev 机预算达标；GPU 保持 opt-in；parity 语料 0 delta | OPEN | — |
| T20 | PSD 写回二轮 | 真 mask 通道 + 剪贴链写回（ag-psd writer） | 语料 re-save verdict ≥223 + 新 mask/clip 行绿 | OPEN | — |
| T21 | P3 会话 | 延时摄影（v12 时间线走笔画记录 → GIF/APNG）、崩溃 journal（手势中途恢复） | 延时摄影确定；journal 恢复手势 | OPEN | — |
| T22 | P4 agent | MCP 握笔驱动（ui.pointer 语义搬到 opId 模型）、笔画库 op（addStrokes/exportStrokes）、骑变换的部件局部坐标 | | agent 重放笔画集逐位一致；部件局部重放精确骑变换 | **进行中 —— 旗舰重放半边已演示（2026-11-14，经 T10）**：`scripts/paint-replay-probe.ts (native CLI required; npx tsx scripts/paint-replay-probe.ts)` 经原生 CLI 端到端——strokePath v2 在图层 A 作画（record: true、seed 123、散布、压力/倾斜/旋转通道），记录的笔画从 manifest JSON 回放到图层 B，pixel-hash A == B（SAME）；同 op 确定性行（一个 ops 文件画 A/B）也 SAME。余：MCP 握笔驱动面、笔画库 op、部件局部坐标 | OPEN | — |
| T23 | Genesis ③④ | 皮肤 ramp + 质感笔刷预设（阶段③）、参数化人像（阶段④）——共用笔刷面 | Genesis 头像渲染上的厚涂过关（与开发计划 C5 共闸） | OPEN | — |
| — | DEFERRED（owner 可见） | 应用内 3D 底稿、径向/曼陀罗对称（开工时从 PS/Krita 立规范）、径向菜单、第二视图、CMYK/Lab 原生通道绘画、WASM 滤镜插件 | — | DEFERRED | 开发计划 §5 |

## 验证约定

- 探针点跨迭代稳定；合成真值输入（线性压力坡、正弦抖动、缺口轮廓）
  让每台仪器有精确期望值。
- paint-direction §盘点的 38 条记分卡在每个开发计划阶段边界重打分
  （T12 后 → C3 条目；T16/T15 后 → C4；T18–T21 后 → C5；T22/T23 后
  → C6）。
- 他们 open 的手感 issue（深研 §4）是质量线不是天花板：移植票过他们
  的测试**且**过我们的仪器。
