# 无中生有线（Genesis）— 零生成模型的 agent 创作

[English](genesis.md) | [中文](genesis.zh-CN.md)

**状态：研究沉淀（2026-11-12）；四缺口已全部落地（2026-11-12，见下），
待启动两个试点验证。** 本文档是这条线的 charter + 研究底稿：主张、依据、
已定决策、缺口清单、试点方案。

> **纯代码路线的爆发：Claude Fable 5.2（2026-11-13 知识收集）**：Anthropic 新旗舰（定位在 Opus 之上）把'代码画图'推到了新高度，三条实测震动行业——(1) Anthropic 工程师 Felix Rieseberg 一条提示词、零人工干预自主跑约 8 小时，从零生成可玩浏览器 FPS《Saltline》（445M 输入 + 2.7M 输出 token，缓存价约 550 美元；图形全部程序化生成、无导入素材，产物是打包 Three.js 的约 1.4MB 单 HTML）；(2) Matthew Berman 三行提示词让它在 UE5 里复刻《战争机器》关卡（约 85 亿 token，估 1.5 万美元）；(3) **纯代码动画**：不用视频生成模型、没有关键帧/素材/时间轴——直接写 JavaScript/Canvas/SVG/Three.js（甚至 4800 行 Python 调 Blender API）逐帧程序化绘制每一帧；水墨/水粉风格的原理是**把'墨的浓淡、晕染、留白、干燥透纸'写成半透明分层渲染函数 + 噪声纹理 + 白底透出**，同一 10 秒场景三种手绘风格全代码绘制（Higgsfield 实测），复刻 Riso 孔版印刷风约 3500 行 Canvas 2D。**机制要点**：长时程 agent 循环（单 agent 拥有整个项目优于多 agent）、缓存上下文定价使 4.45 亿 token 的反复自读在经济上可行、图形学语料（Three.js/WebGL/Canvas/Blender）的内化、以及'风格语义 → 可编程的数学/噪声/分层渲染函数'的转译能力；仍需人类掌舵（ tendency 过度复杂化，质量需人工判断）。**对本线的含义（2026-11-13 owner 实测修正）**：owner 用 GLM 亲自复现 Blender 路线——跑了数小时未能产出接近可用的建模，远谈不上 3A。demo 与复现的落差归因：模型代差；缺视觉闭环（每轮必须渲染→看图→改，只看报错文本的闭眼写 3D 必败——这是最可能的单点差距）；demo 结构本身是单机位渲染 + 光照遮丑 + 幸存者偏差（Rieseberg 幕后还有 2 小时人工修补），一段视频里好看与建模可用难度差一个量级。**已验证范围收窄为：纯代码 2D 图形（Canvas/SVG 动画、分层渲染函数）与场景摆设式 3D 渲染；可用 3D 资产未经验证。审美层级二次实测（owner 补充）**：有视觉模型、加上渲染→看图→改循环后明显好转——确认闭环有效；但距离可用仍差很远，根因定位：**建模搭好只是基础，渲染/贴图/材质才是大头，而这里是模型审美知识与理解的层级碾压处**。几何有规则可校验（闭环能验结构），渲染贴图是隐性品味——磨损要长在缝隙里、粗糙度变化要讲使用故事、光温要叙事——这类知识活在艺术家手上，语料稀疏编码；批评用的视觉模型同样缺这层，闭环因此收敛于“语法正确、艺术平庸”。**命题锐化为一条分界线：风格可编码为规则→代码路线可行（扁平 2D/水墨/Riso/排版网格）；审美是隐性品味→只能靠权重（生成模型把数十亿专业图的品味烤进了参数，这正是 owner 的 GPT 一次出图能成立的原因）。混合形态 = 生成出隐性品味的底，代码叠规则可编码的精。****北极星重定义（2026-11-13，owner 指正——本线最重要的一条）**：owner 指出我低估了 PS 与人类大师——真正要'找到并学习'的无中生有是数字绘画：阮佳/WLOP/Artgerm/Craig Mullins 级的大师在空白画布上徒手画出真人。拆解该技艺（本线的真 spec）：Loomis 构造（球体+切面+比例）→ 灰阶明暗先行（3-5 色块、单光源、notan）→ 切面形体渲染（光过渡、投影、虚实边缘=edge control）→ 肤色次表面散射直觉（耳透红、暗部偏冷、湿区高光）→ 毛孔质感笔刷与统一调色收尾。**关键洞见：大师的'无中生有'= 内化的世界知识 + 规则化流程 + 少量参考锚点（'每个画家都在用参考'），而这条管线是算法的、显式的、可教学的**。它与扩散模型同构（都压缩了解剖/光影/材质的世界知识），区别只是显式 vs 隐式权重——显式即可编码。先例已存在：3DMM 参数化人脸与 Unreal Metahuman 用纯图形学（参数+次表面散射着色器，零扩散）做到照片级人脸。**①已落地（2026-11-13）**：`faceTemplate` op（src/paint/facetemplate.ts + ops.ts）——颅球椭圆+眉线赤道+中线+侧平面+下颌楔+三分线+五眼定位+按 lightDeg 分侧的 Asaro 块面（明暗/中间/阴影/深四级灰），lines/planes/both 三模式，确定性可 probe；光栅化走 pathfill 已验证的覆盖率内核，笔画=逐段独立四边形（链式单多边形会被 even-odd 填成整面——踩过已记录）；Rust 镜像待补（TS 面先行，原生 CLI 暂不可用此 op）。**②已落地（2026-11-13）**：`mode: 'render'`（renderHead）——头部编码为解析高度场（颅椭球+面部质量椭球软缘穹顶 RSS 混合，鼻楔/眼窝凹陷/眉嵴/颧球/下巴隆起为多项式 bump），法线=中心差分，Lambert+ambient+朝下表面遮挡；全部多项式+IEEE sqrt（Rust 镜像可复用同式）。工艺教训：轮廓半宽用椭圆剖面（圆头顶），高度衰减用软缘——两者是不同的关注点；侧光下鼻梁正面落入 ambient 是物理正确，验收断言要测鼻梁左右侧的明暗差而非"鼻梁 vs 眼窝"。**阶段①+②按实测重建（2026-11-13，owner 纠正——"第一步脸型构造就错了，好好看照片"）**：球+楔是示意图，被当成了脸本身——颅圆当上半张脸+两条直线楔到下巴，读作鸡蛋。重建基于网格标定的照片读数（4 倍放大+坐标网格叠加，人眼读地标）：探测脚本的色彩滤镜把**被照亮的头发误判成皮肤**（最大脸宽虚胖到 123px）、把**脖子误判成下巴**（脸高 163px vs 真实 111px）——第一次脚本测量的所有比例全是错的；在有发帘遮挡的脸上，标网格人眼读数才是真值。真实模型：眉 24% / 眼 37% / 鼻底 64% / 嘴 78%（占脸高）；可见最大宽度在 t=0.50（颧骨在脸高中点）；轮廓是一条连续曲线 0.63→1.00→0.21（圆下巴，永不收尖）；发量宽 ≈ 0.68·脸高、掠过下颌两侧；发冠 crest 在冠高 51% 处。实现：OUTLINE 锚点表+Catmull-Rom 样条，唯一的 buildGeom 同时供 ① 构造线和 ② 渲染剪影使用（构造与渲染不可能漂移——同一个函数），转头特征带透视缩短（sideX 远侧 −45%·|turn|）。工艺教训：眼窝凹陷变暗的是**坑壁**不是坑底（Ny 遮蔽活在斜坡上）；两个阴影穹窿之间的谷地会吞掉主光并反转光向（faceD 加宽到覆盖太阳穴）；纯侧光掠掠过鼻脊（+z 面上 Lz=0），亮的是坡面不是梁；五官尺寸比例照网格读（虹膜 ≈ 0.05·脸高，唇总厚 ≈ 0.099·脸高，五眼严格成立）。Rust 镜像仍欠；②.7（发丝/脖颈/肩）、③（肤色渐变）、④（参数化人）待做。**第二次纠正（2026-11-13，owner："你对照片脸和头发的理解有问题；先专注脸型五官皮肤"）**：6 倍裁图暴露两处结构性误读——(1) 头发是撩到耳后的：发帘不遮脸，太阳穴到下颌的完整轮廓全部可见，双耳外露（含耳钉），头发只以三种形态出现：发冠穹顶、脸缘外的一条细边、耳后向下颌两侧展宽的波浪；(2) 脸几乎和高度一样宽：maxW = 0.885·脸高（旧的 0.685 是肤色滤镜把阴影中的脸颊边缘截掉了）。最终实测基准：脸高 = 0.80·h（冠顶 0.20h），眉 0.296 / 眼 0.425 / 鼻底 0.743 / 嘴 0.823（占脸高）；瞳距 ±0.24·maxW（眼大、位置偏低、外角上扬、上睑盖住虹膜上缘、双眼皮褶）；鼻翼 0.33·maxW；嘴角 0.37·maxW。随本轮落地的渲染工艺：瓷肤渐变（高明度低饱和暖调、冷偏移必须轻微——过重读作灰紫）、脸颊腮红区、鼻唇沟软痕、亮珊瑚唇（软边透镜）、栗棕头发（不是黑色）、棕虹膜+亮巩膜+细睫毛线（硬边圆盘读作熊猫圈）。测试里的转头语义也已纠正：远侧眼在透视缩短下向中心压缩，近侧眼随特征块平移。工艺层仍开放的：眼形长度（模特眼裂更长更挑）、发浪起伏、皮肤微质感——由 ②.7/③ 承接。**第三次数据修正（2026-11-13，owner："脸扣小了，下巴位置形状不对"）**：严格的肤色分类器（r≥150）把软阴影的脸颊边缘截掉了——放宽版（r≥138，按实测的下颌/脖子色调标定）给出 maxW = 96px = 0.82·脸高（不是 0.77），maxHalf = 0.41·脸高，全部五官比例随之重新归一（眼距 0.247、眼宽 0.104、鼻翼 0.169、嘴角 0.221 maxW）。下巴锚点也加饱满——(0.89, 0.50)、(0.95, 0.31)、(1.00, 0.10)——之前版本只把阴影断开的下巴前缘（22-27px）当成了整个下巴，其实带阴影的下颌两侧有 ~50px。验证纪律：叠加工具（scripts/genesis-face-overlay.ts——构造按照片头盒渲染、55% 混合）现在是裁判；手读数连输它三次。 **owner 随后直接在叠加图上画出了下颌答案（红线）**：颌角在 (77,137)——即 t≈0.69、宽度 0.855·maxHalf、就在全脸宽度处——然后一条平滑 C 弧收到下巴 (115,174)。数字化进下段锚点（(0.69, 0.855)、(0.78, 0.74)、(0.885, 0.583)、(0.958, 0.333)、(1.00, 0.03)）；旧锚点组在 0.11·脸高内跌了 0.37 宽度，印出的是折角而不是下颌的 C 弧。教训：当叠加裁判与 owner 不一致时，owner 画的线就是规格。 **C5 厚涂品味闸门：不通过（owner，2026-11-16——"都假，从头开始的脸型线条描写就不够"）**。owner 的诊断就是方法论：点线面——脸型构造目前是折线笔画（稀疏锚点的 Catmull-Rom），读作棱角/假；线条必须用钢笔工具级别的贝塞尔曲线（锚点+手柄）来描，体块/明暗才可能读出绘画感。修正清单：(1) 全部构造曲线（轮廓/下颌/眉/眼/唇/鼻）换立方贝塞尔求值器——过实测地标且 C1 光滑；(2) 渲染剪影的下颌 C 弧锚点加密；(3) 五官边界软边渲染。此判定阻塞 T23 C5。 **干净重写（2026-11-16，owner：'你最起码给我一个正常的脸——五官清晰、脸色大部分一致、阴影正确；动漫脸也算对'）**：找到并修掉三个致命缺陷。(1) **测量参数管线是死的**：rowRatios/maxHalfRatio/outlineAnchors 在 op 里被校验、被携带，但 drawFaceTemplate 和 renderHead 都从未把它们传进 buildGeom——所有构造/渲染一直在静默使用 canon 默认值（眼睛画在 0.439，而实测是 0.398）。教训：没接通的参数是一个校验抓不到的谎言——要 probe 渲染产物上的行位置，不是 spec 对象。(2) 肤色 ramp 的 Math.max(100,…) 下限把绿色钳到红色之上——整个阴影侧渲染成青绿色。(3) 堆叠的质感层（AOV 色斑、Asaro 加色块、鼻唇沟、泪沟、毛孔噪点、5px 罩釉）糊成一团泥。renderHead 重写为**干净人像管线**：以实测锚点为停靠的一支暖色 ramp（照片自身皮肤亮→暗只差 ~6/255——近乎均匀的底色就是实测真值），保留高度场 Lambert 但换成平光证件照参数（elev 25、ambient 0.62、occlusion 0.14、form turn 0.08；颅穹在发际线处钳平——它的下半曾把可见前额压暗），柔和遮挡掩码（鼻底/唇底/下巴底）只调 I、让 ramp 保持暖色相，清晰的眼睛（巩膜 243/240/236、深棕虹膜+边缘环+高光点、睫毛带向外角加厚、双眼皮褶），实测色的丘比特弓唇+唇缝，以及**实测轮廓的干净头发**——HAIRW 表来自暗像素逐行扫描（发冠顶在发际线上 0.28·脸高，发帘平台期 0.58·脸高；旧公式封顶 0.47·脸高——头盔头的根源）——耳朵删除（照片里头发盖住耳朵）。五官尺寸按暗行程扫描重测：眼半宽 0.084·脸高，鼻孔间距 ±0.056·脸高（旧值 0.016·h 近了 3 倍），唇宽 0.156·脸高。数值闸门：scripts/genesis-face-verify.ts——14 项 probe 全绿（额头/双颊/下巴亮度散布 15.6，照片 ≈11；鼻底 −27；虹膜vs巩膜 −200；睫毛深；头发暖色/深色+发冠受光）。对照表诚实化：三栏同处一个 head box（照片 20..183 行），渲染按 faceH 0.761 对齐（发际线 59 / 下巴 183 精确重合）；faceread 的 outlineAnchors 不再传入（其宽度剖面在眼/嘴暗行程行被砍半——已污染）。画→检循环：得分 0.905（照片 0.933），地标偏差 ≤3.2px。教训：阴影只调 I、永不偏色相（色斑=泥）；参考照片是平光——重形式打光对这个 brief 本身就是错的；先测量（暗行程扫描给出精确几何——之前三个'比例'都是错的）。 **面部绘画功能完整交付（2026-11-17）**：笔画规划器以一等公民功能交付——format-first（三个 op）、MCP（compo_face_paint 组合工具）、编辑器「面部绘画」面板（拟合→底图→笔画，色板实时显示）。faceFit/faceRender/planStrokes 上 op 面（格式 v14：layer.faceFit 持久化拟合调色板 + 6px 光网格 + 几何 + 6px 规划场——只有参数，零照片像素）；拟合/规划模块是纯 TS，CLI、MCP 服务与编辑器逐字共用（浏览器安全——matte PNG 解码留在 Node 侧）。过程中修掉的规划器 bug：记录颜色比例（8-bit 通道在引擎里 >1 钳成白色——全线归一），发丝侧锁（逐点符号翻转使钳位笔画跳到对侧——全宽横带）。闸门：规划器确定性 4/4，op 闭环 3/3（真照片 fixture：faceFit 存 v14 参数 → faceRender 画拟合脸 → planStrokes 追加 60+ 可重放笔画，同种子 = 同计划），套件绿。剩余的工艺迭代是参数工作（发丝密度/形态、睫毛形状、photocraft procedural.rs 的多刃笔尖）。

**最终一试 + PHOTOCRAFT 对标（2026-11-16，owner 指示：用尽工具、再对标 photocraft 官方能力）**

最终一试的测量升级：眼带暗像素聚类一锤定音（两簇 x84-100 / x135-151，中心 92/143——瞳距 51px = ±0.265·maxW；zai 视觉模型把同一裁图读成瞳距 30——**视觉模型在这个分辨率下不是关键点仪器**；标定分类器胜）。eyeDX 重测 0.206·脸高。渲染线对照片边界的逐行探针验证：每个测量行偏差 ≤2px（眼/眉/颌角）。**几何已由数字证明正确。**

**photocraft 有什么（官方，来自源码）**：YuNet CNN 人脸检测器（libfacedetection 移植，BSD-3，纯 Rust，~100KB 权重，完全离线）——输出人脸框+**五个关键点**（双眼、鼻尖、两嘴角）带置信度；消费方：Face-Aware Liquify、Select›Color Range 的人脸检测、`image.detectFaces`（把人脸报告给脚本和 AGENT）；另有 liquify 网格变形。**photocraft 不能做什么**：从零画一张脸——零生成、零构造、零参数化人。它只能检测并变形**已有照片**。

**结论**：两条线互补而非竞争。photocraft 的 CNN 关键点恰是这条线缺的测量仪器（眼距三轮震荡本该是一次 YuNet 调用解决）；它 BSD-3、纯 Rust、无运行时依赖——可移植进 compo 的 engine-rs 作为 `faceLandmarks` 探针（与 u2net 抠图的集成同一模式）。这个移植是下一个测量升级：Genesis 构造获得 CNN 级关键点输入，owner 画线修正的闭环收得更紧。**落地路径（每步可 probe）：①人脸构造模板 op（Loomis 几何层）②明暗渲染 recipe（单光源切面+边缘虚实，现有渐变/模糊/笔刷 op 可承载）③肤色 ramp+质感笔刷语义 ④终态=参数化人像引擎（调参得人、调光得景）。检索拼贴只是这条管线里的素材层，不是北极星本身。 compo 的 manifest+ops 恰是同一模式的确定性特例——agent 写 op 序列 = Fable 写 Three.js，渲染词汇表就是我们的护城河（来源：thenewstack.io/claude-fable-game-demos、techpowerup.com/354636、higgsfield.ai 三风格实测、知乎《靠代码吞噬一切》分析）。

**线稿阶段收官（2026-11-13 → 11-20；完整复盘见 [docs/line-art-retrospective-2026-11-20.zh-CN.md](line-art-retrospective-2026-11-20.zh-CN.md)）**：复刻线第一阶段定稿——8 天、231 个提交、约 29 个生成器版本、8 轮冷判、3 套痕迹架构。定稿物：生成器参数线（照片锚定五官）+ **owner 手绘笔画**（下颌 U 线、左耳结构、下巴修正）经直接合并工作流（owner 在修正层画 → 压平 → 图层重置；合并脚本 `demo/portrait-merge.ts`）合成一张位图。**本阶段存在的意义就为记住一条原则，而我们重学了四次**：owner 画出来的线就是规格，程序只做机械活——11-13 发明（红线标注数字化）、11-16 重发明（draw-detect-compare）、11-19 再发明（痕迹重放）、11-20 定型（直接合并）；每次滑回"写参数让程序画对"（v28 矢量化的 400 行、泛洪钳制的跷跷板）都耗时数天，而 owner 画一笔之后几小时内就被删除。**工具层判决**：那些弯路（明暗渲染头、模板精修轮、矢量化）全都源于把 compo 当**画布 API**（paintStroke+参数）用，而不是当**图像处理器**（图层/蒙版/混合模式/色阶）用；上色阶段把这条硬化成规则——颜色从照片采样+蒙版+混合模式+调整层来，owner 只表达"哪里不对"，位图手术必须在副本上做、看过结果才能碰 live（嘴巴事故：擦除框削掉下唇且先推后看）。
>
> **A/B 实测（2026-11-13，owner 执行）**：同一 brief（逛街遇见出轨）双路线对比——合成路线失败（免费 CC 档案无情绪类目，拼贴无法合成特定表情的瞬间）；owner 用 GPT 免费版一次出图即成立（表情/视线/牵手/真实街景全对，仅手部含糊与品牌商标两处 nitpick）。实测确认：照片叙事段归生成、精确设计段归合成（同日奶茶海报 TASK 03 零错字精确价格对照）。混合形态（生成图作素材 op、文字品牌层由确定性引擎叠加）是产品方向。
>
> **落地快照（2026-11-12）**：缺口 1 → `compo_asset_search` /
> `compo_asset_import` MCP 工具（Openverse 真网验证）+ 本地缓存库 +
> credits.json；缺口 3 → `paintProcedural`（六种程序化背景，双引擎字节
> 一致）；缺口 2 → format v12 文档时间线（`setTimeline`/`setKeyframes`/
> `along` 路径骑行/缓动/GIF+APNG 导出/`render --frame`，双引擎 5 帧
> 0 delta，见 scripts/timeline-parity.mjs）；缺口 4 → `alignLayers`/
> `distributeLayers`/`setSwatches`/`paletteApply`（双引擎 parity PASS）。
> 记录在案的后续增量：原生 APNG 编码器（TS 为准）、Rust MCP 面镜像
> asset 工具、时间线的手册页、字体/模板资产（授权=打包决策）。

## 主张

文生图 / 图生图 / 代码画图 / 动画，全程**零生成模型调用**（不调 API，
不跑本地模型）：LLM agent 出**结构与检索**，网络出**素材**（免费），
compo 出**像素**（确定性分层合成）。产物分层可编辑、逐字节可复现、
probe 可自证、边际成本为零。

## 研究结论（2026-11 三路调研）

### 本质：分布采样 vs 程序合成

| 维度 | 模型生图（分布采样） | 代码画图（程序合成） |
|---|---|---|
| 表示 | 像素，语义隐式在权重里 | 结构（场景图/图层树），语义显式 |
| 像素由谁决定 | 模型采样，不可解释 | 引擎确定性计算，逐字节可复现 |
| 迭代 | 重采样/全局重编辑，牵一发动全身 | 改一个参数，局部重渲染，零扰动 |
| 文字 | 拉丁文基本解决；中文长正文 75–90% | 完美（真字体、逐字可改） |
| 计数/坐标 | 硬伤（实测 4 个物体报 6 个） | 由坐标与引擎布局保证 |
| UI/图表 | 乱码标签+假数据，只能出概念图 | 领地（声明式语法+确定性布局） |
| 品牌资产 | 无法精确复用矢量 logo | 原样复用 |
| 照片级真实感 | 已解决（护城河） | 原理性做不到 |
| 确定性 | 同 seed 同提示不保证同图 | 位级可 diff、可回归 |
| 输出 | 扁平位图 | 天然分层 |
| 成本 | $0.02–0.21/张、6–16s、线性计价 | 渲染边际≈0，改动免费 |

生成模型回答"这东西**长什么样**"，代码画图回答"这东西**是什么**"。
人类在 PS 里的创作从来都是第三条路：**结构（图层树）+ 有出处的素材**。

### 生成模型的结构性失败面（= 本线的机会面）

工程性会持续改善：CJK 短文本（GPT-Image-2 声称 ~90%）、多轮一致性
（GPT Image 2.6 主打 5 轮编辑不漂移）、分辨率档位。结构性难解：

1. 逐像素可编辑——改一个元素≈重采样；
2. 确定性——同 seed 同提示不保证同图，模型静默升级改输出（官方论坛
   /GitHub 多起投诉），生产管线不可依赖；
3. 精确几何/计数/坐标（GenSpace/MMSI/SenseNova 实测）；
4. UI/图表/数据图——业界共识只能出概念图；
5. 品牌矢量资产精确复用；
6. 真语义分层——Seedream 5.0 Pro 的"分层导出"是事后拆解（2–20 层
   透明 PNG），不是真语义图层；
7. 边际成本线性 + 生成图可版权性未决。

能力现状（2026-11，Artificial Analysis）：闭源榜首 GPT Image 2.6
（Elo 1262，自回归）；Nano Banana 2.1 $0.034/张；Seedream 5.5（DiT）
$0.02/张性价比王；开源第一 FLUX 系 Elo 1067，差距约 200。**照片级
真实感已解决——那是对方的护城河，不是我们的战场。**

### 人类在没有模型时怎么创作（PS 的玩法 = 本线的 spec）

photobashing 的本相就是"两个萝卜当腿"：创造力在**检索词**与**改造链**，
不在像素采样。人类像素来源全是有出处的：实拍、素材库、手绘、3D 渲染
pass、程序化（噪声/节点图）——没有一个是采样出来的。

| 改造步骤 | compo 现状 |
|---|---|
| 抠出来 | setMask 全家 + u2net 抠图（CPU 原生推理 bit-identical）✓ |
| 造背景 | paintGradient（linear/radial 多 stop）✓ |
| 合成 | 混合模式 + 蒙版 + clip/clipFold ✓ |
| 统一（调色/光效） | 调整层全家 + lens-effects/icc ✓ |
| 排版 | text 层（canvas+Skia 双栅格）✓ |
| 修饰 | 十种笔刷 + liquify 14 工具 + heal(PatchMatch) ✓ |
| **检索素材** | **缺——本线要补的第一块** |

PS 的程序性雏形（actions=宏、智能对象=函数调用、调整层=非破坏参数）
正是 manifest+ops 的前身；compo 已能读 atn/asl/PSD——人类 30 年
程序性创作遗产可直接吸收。

### 单图：当前三条主流路线

- **(a) 端到端模型**：GPT Image 2.6、Nano Banana、Grok Imagine、
  Seedream、MJ（无 API）；开源 FLUX.2/FLUX 3 Klein、Qwen-Image
  （CJK 最强开源）、Z-Image Turbo（8 步蒸馏）。
- **(b) 设计产品包模型**：Canva（Magic Layers 把生成图拆成可编辑图层）、
  Gamma（100M 用户/$100M ARR）、Microsoft Designer、Adobe Firefly。
- **(c) 代码绘图**：v0/Lovable/bolt（HTML→截图，Lovable 8M 用户
  $200M ARR）、Recraft（原生 SVG）、Mermaid/ECharts、Paper2Poster
  （NeurIPS 2025：parser→planner→renderer→可编辑 pptx）、Claude
  artifacts/GPT Canvas。

适用矩阵：文字密集海报/UI/图表/品牌物料 → (c)；照片级/艺术 → (a)；
大众模板 → (b)。学术已测绘的失败模式：**布局必须交给引擎**（LLM
硬编码坐标必然重叠溢出）；纯 LLM 写 SVG 艺术性不足（Chat2SVG 要靠
扩散精修）；理解 > 生成 > 编辑难度递增（SVGenius）。

compo 的位置 = (c) 的强化版：渲染词汇是 **PS 级像素合成**而非
HTML/SVG 级，恰好补纯代码路线"输在材质光影"的最大短板的一半。

### 动画：本质是"结构关于 t 的函数"

生成式视频（Veo 3.1 / Kling 4.0 / Runway Aleph；Sora 已于 2026-03
关停，$1M/天烧不起）硬限制：时间漂移/闪烁未根治、精确轨迹与缓动
不可指定、改一个元素≈重生成、非确定、文字/UI 动画重灾区、8–30s
上限、成本线性。

结构优先栈全面 agent 化（本命题的产业验证）：AE Creative Agent
（MAX 2026，写表达式）、Remotion 官方 Agent Skills、LottieFiles
Motion Copilot + Creator MCP、Rive、Spine/Live2D。结构式把动画当
**参数扫描**：确定、可改、重渲免费。

compo 现状：`setLayerAnimation`（format v7）是**帧=素材**的 GIF
timeline（每帧一个文件 + delayMs）；encodeGif + SS 超采样管线已
验证；**关键帧/tween/缓动/路径动画模型缺失**——时间维是本线的
核心 core-raise。

### 产业动向验证命题

Seedream 5.0 Pro 分层导出（事后拆解非真语义层）、GPT Image 2.6
SVG/markup 编辑层、Canva Magic Layers 拆图、gpt-image 被
Adobe/Figma/Canva 吸收为编辑器素材源——生成与结构双向收敛，
"**结构是 agent 原生表示**"被产业行为反向确认。本线是顺风。

## 已定决策（owner，2026-11-12）

1. **线名：无中生有线。**
2. **全程零生成模型**——API 与本地模型都不要。免费是第一需求。
3. **网络即素材库**：三层来源——

   | 层 | 来源 | 成本 | 状态 |
   |---|---|---|---|
   | ① 无 key CC0/公有领域 | Openverse（7 亿+ CC 作品聚合）、Wikimedia Commons、Met/Smithsonian（公有领域艺术=纹理花纹金矿） | 0，无账号 | **本机已验证**（Openverse 直接可用；Wikimedia 可达，查询需 gsrnamespace=6） |
   | ② 免费 key API | Unsplash / Pexels / Pixabay 免费额度 | 0（免费注册 key） | 可加 |
   | ③ 登录委托 | 无 API 的站（千图/站酷/Pinterest 等），浏览器自动化 + 用户自己的账号 | 用户自己的会员 | 工作流形式 |

4. **法律红线**：登录委托地位干净（用户给账号=用户授权，agent=代办，
   与人类助理同一法律地位）；不绕水印、不绕付费墙、原始素材不二次
   分发、许可证元数据随素材走（CREDITS sidecar）。纯爬虫（Google
   图片抓取）不做——法律脏，且有了①②不需要。
5. **本地素材库**：下载一次缓存，之后离线免费复用。与"无运行时下载"
   硬底线相容：安装即用仍全离线，素材线是可选能力层（与 ML 模型同
   地位），断网降级走缓存。
6. **免抠优先**：透明 PNG 素材是半成品（千图网该品类的存在即需求
   证明）；检索词工程是 agent 的活
   （"carrot isolated white background side view"）。

## 缺口清单（启动 checklist）

1. **asset MCP 工具**：`asset_search`（关键词+尺寸/方向/许可证过滤）
   / `asset_import`（下载→可选抠图→`addLayer.imageSource`→出处记
   CREDITS）+ 缓存库。当前最大的空缺。
2. **时间维 core-raise**：关键帧/tween/缓动/路径动画，把
   setLayerAnimation 从"帧=素材"升级为"帧=t 的函数"，渲染进现有
   encodeGif；导出补 APNG/WebM。动画试点的先行条件。
3. **程序化素材 op 家族**：噪声/纹理/图案/光斑——零依赖的引擎内
   背景，与网络素材互补（离线兜底）。
4. **版式资产**（字体/色板/模板 data）——后置。
5. **布局抓手**——probe 起步够用，后置。

## 试点（启动验证）

| 试点 | 对照组 | 验收 |
|---|---|---|
| 中文文字密集海报 | 同题 gen API 出图 | 零错字、probe 通过、单层改动零扰动、逐字节复现、¥0 成本 |
| N 帧动效贴纸 GIF | 同题 i2v | 无漂移、单元素编辑不重生成其余、边际成本 0（需缺口 2 先行） |

试点①现有能力即可打（素材走缺口 1 的管线）；试点②依赖缺口 2。

## 定位与诚实边界

$0.02–0.21/张、6–16s、非确定、每次改动重付费 vs 素材线 ¥0、确定、
可编辑、probe 自证、下载缓存后零边际。

**照片级"无中生有"不在射程**（除非将来把生成模型降级为一个素材 op
——即 generative fill 在 PS 里的位置）。本线战场 = 设计图段：文字、
几何、版式、品牌、图表、UI、信息图、动效贴纸——生成模型的系统性
失败段，也是其原理性死穴段。

## Sources（2026-11 调研）

- [Artificial Analysis 图像榜](https://artificialanalysis.ai/image/leaderboard/text-to-image)
- [Seedream 5.0 Pro 分层导出](https://seed.bytedance.com/en/blog/beyond-generation-it-understands-design-introducing-seedream-5-0-pro)
- [GPT Image 2.6](https://openai.com/index/introducing-images-2-6) /
  [Nano Banana Pro](https://blog.google/innovation-and-ai/products/nano-banana-pro)
- [StarVector（SVG 生成）](https://starvector.github.io) /
  [SVG 空间推理公开基准](https://simonwillison.net/2025/Nov/25/llm-svg-generation-benchmark)
- [Design Arena（代码画 UI 公开榜）](https://designarena.ai) /
  [Paper2Poster](https://github.com/paper2poster/paper2poster)
- [Canva Visual Suite 2.0（Magic Layers）](https://www.businessworld.in/article/canva-unveils-visual-suite-20-doubles-down-on-ai-powered-tools-for-individuals-teams-and-enterprises-553563)
- [Sora（2026-03 关停）](https://en.wikipedia.org/wiki/Sora_(text-to-video_model)) /
  [Runway Aleph](https://runway.com/research/introducing-runway-aleph)
- [Remotion Agent Skills](https://www.remotion.dev/docs/ai/skills) /
  [LottieFiles AI](https://lottiefiles.com/ai) /
  [AE Creative Agent](https://www.awn.com/news/adobe-brings-ai-agents-after-effects-premiere-adobe-max-2026)
- 空间/计数基准：[GenSpace](https://arxiv.org/html/2505.24870v2) /
  [ImagenWorld](https://tiger-ai-lab.github.io/ImagenWorld) /
  [SVGenius](https://github.com/ZJU-REAL/SVGenius)
- 素材源：[Openverse API](https://api.openverse.org/v1/images/?q=carrot&license=cc0) /
  [Wikimedia Commons API](https://commons.wikimedia.org/w/api.php)
