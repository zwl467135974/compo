# 供编辑 compo 项目的 AI agent 参考的注意事项

[English](AGENTS.md) | 中文

compo 项目为你而设计：一个含 `manifest.json` + `images/` 的目录。
schema 见 `docs/format.zh-CN.md`。以下规则保证你的编辑安全。

## 编辑项目

1. **永远通过 ops 变更，绝不手改 manifest.json。**
   `compo apply <dir> <ops.json>` 会验证完整结果并原子保存；一个坏批次
   不会改变任何东西。MCP server 的 `compo_apply` 是同一回事。MCP 上的
   可变调用都带 `opId`：客户端超时后用**同一个** opId 重发会重放已记录
   的结果而不会重复执行（绝不双重应用）；拿不准就先查 `compo_status`
   确认那次调用到底跑没跑，再决定重发。
2. **按 id 引用图层。** id 在重命名后保持稳定。同一会话内不要复用已删除图层
   的 id——它们可能还活在其他编辑器的 undo/历史里。
3. **像素经 `addLayer.imageSource` 带入**（拷贝进 `images/<id>.png`）。多图层
   共享同一资产用 `importImage` + `imageFile`；换图层像素用 `replaceImage`
   （id 保留）。蒙版走 `setMask`——`source` 导入，或 `fill` 程序化合成
   矩形/椭圆（luma = 显现强度）。绝不引用项目外的文件——加载器的路径监狱
   会拒绝。16-bit PNG / EXR 源备为深图层（格式 v5，自动升级）；HDR 与
   精度工作用 `compo probe --deep` 验证（float 读数，数值可超 1）。
4. **调整图层 opacity = 强度。** 优先用带蒙版的调整层而不是烘焙像素；蒙版与
   强度保持可编辑、可回退。

## 验证你的工作

5. **用 `compo probe` 验证，别靠肉眼。** 点返回精确 RGBA；区域返回
   mean/min/max/coverage；`stats` 返回蒙版内的分位数和相对参考层的有符号差；
   `profiles`、`tracks`、`fields` 找边缘、找线、找方向。对齐/覆盖/颜色这类
   问题，探针胜过视觉模型，而且零成本。
6. 好的循环是：`apply → look → probe → adjust → probe`。用 `compo_render` 的视图去
   看——`rect` 加 `scale` 取局部，`layers` 单独看一层（隐藏的也行），
   `channel: "mask"` 看蒙版——它直接回图；`compo_face_grid` 给参考层与作品的差异
   排位。迭代中保持探针点位稳定，数字才可比较。
7. 结构性改动后如果碰了不寻常的东西，跑 `compo validate`——错误会一次性列出
   所有问题。
8. **读回复——它是回执。** 每次 apply 都会点名改动的图层、删除的图层、写入的
   文件，并为每层给出外接框、覆盖率、平均色和蒙版显现比例（写入的蒙版附 ASCII
   示意图，写入的图层附缩略图）。一张出来的空图层、一张把整张画布都显现的
   蒙版，在做出它的那一轮就看得见——不要盲改完就走。
9. **改不起的批次，先看再落。** `compo_apply` 带 `dryRun: true, preview: true`
   在临时副本上跑这一批，把结果作为图像返回；不带 `dryRun` 再发一次之前，什么
   都不会保存。另外 `updateLayer` 补丁里的 `null` 表示清除该字段——解除剪贴就
   这么做（`{ "clipTo": null }`）。
10. **蒙版也有 op。** `refineMask` 用编辑器自己的内核原地精修图层蒙版——
   `expand`、`smooth`、`shiftEdge`、`contrast`、`feather`、边缘感知的 `guided`
   羽化，以及 `snap`（在半径之内，轮廓移到它够得着的图像边缘上）。
   `setMask { faceParse: { classes } }` 把解析过的照片的某个类别（`hair`、
   `skin`、`lEar`……）做成蒙版。解析时用围着主体的框（`faceParse { id, rect }`）：
   不管图层多大，模型看到的都是一张 512² 的图，解析整张照片会丢掉一只耳朵。
   回复里的 ASCII 示意图就是显现区域——先读它，再信任这条边缘。
11. **锁和 owner 的作品不是建议。** 会改动锁定图层的 op——像素、蒙版、位置、
   存在与否——一律被拒绝；整层改写一个是（或可能是）owner 的图层同样被拒绝：
   `removeLayer`、`replaceImage`、换蒙版、`setStrokes`、对整层跑一遍的规则。
   错误信息点名图层和出路。读它：看一眼这个图层，往上画能解决就往上画，
   确实要整层改写时，只给那一个 op 加 `force: true`。没有 `madeBy` 的图层
   就是来源记录出现之前的所有图层——在 owner 也在用的文档里，把它当作
   owner 的。确实是自己的图层，说一次就放行：
   `updateLayer { id, patch: { madeBy: "agent" }, force: true }`。
   回执里的 `madeBy` / `touchedBy` 告诉你动的是谁的图层。
12. **文档里可能还有另一只手。** 编辑器按图层合并 agent 的写入：只在 agent 一边的
   图层和字段会落地，owner 一边的修改留下，真冲突会在「外部修改」对话框里点名。
   同步是一条撤销记录，owner 可以驳回它。agent 面的 `applyOps` 在提交前会再次比较
   `manifest.json`；如果编辑器在批次运行期间保存，它会在新清单上重跑。遇到重试错误，
   不要绕过 ops 自己改清单。
13. **任何规则之前，先读 owner 的修正。** owner 亲手改正你的作品时，编辑器会把它提交
   成一个修订，应用回复在 `review` 里说明。调用 `compo_revisions`，看每一张未读的
   叠图——owner 的笔画画在照片上，带着说明和随修订提交的标记——然后把
   `read: ["r-…"]` 随应用规则的那一批一起传。在此之前，会整层改写受保护图层的规则
   会被拒绝，`force` 也不行。标记也是写给你的：用 `resolveMark` 加一句做了什么来
   回答；owner 写的标记永远不要删除。

## 思考预算

在这里干活的模型，对最小的事情想得最久。下面几条管的是“花多少力气”，每一条都能对照
会话记录核对：

- **思考量跟风险成正比。** 改一条断言、一句注释、一个名字，同步一份文档：直接做。
  值得反复推演的只有设计决定、同时改到两个引擎的改动、还没复现的缺陷。
- **定过的事不再推演。** 这个会话里或文档里已经定了的设计就是定了的。不要因为上下文
  被压缩摘要过一遍就重新推导一遍——理由在备注和提交说明里。
- **改了什么就测什么。** 迭代时只跑覆盖这次改动的那个测试文件
  （`npx tsx test/<name>.test.ts`）。`npm run typecheck` 和 `npm test` 是提交前的那一道
  门——跑一次，不是循环。`.zcode/hooks/think-budget.mjs` 会拦下工作树没变时的第二次
  全量运行；确实需要重跑时，在命令前加 `RETRY=1`。
- **按需要读，读一次。** grep 到符号，读那一段，动手。又去读一个没变过的文件，说明
  方案还没定——先把方案定了。
- **搜索有预算。** 两次有针对性的搜索都没找到的名字、文件或设置，该问 owner，
  而不是把整块硬盘翻一遍。
- **说一声在做什么。** 长步骤之前一行，之后一行。十分钟不出声的一轮看起来像卡死，
  owner 会来打断它。

## 哪个模型干什么：一个规划，一个执行

owner 的长期约定（2026-12-01；2026-12-02 起执行的一轮改由子代理来跑）。GLM-5.4 规划并验收，
GLM-5.3-Flash 执行。凡是会改动仓库的工作，动手前先看当前是哪一个——系统提示里写着模型名，
`ListModels` 标着当前那一行——按它办：

- **GLM-5.4 做规划。** 调查、定方案、写工单：改哪些文件、每个文件改什么、跑哪一个测试
  文件、每一步怎样算完成——放在 `scratch/` 下。优先把工单的代码做成补丁：在一份一次性的
  工作树里落上、编译、把点名的测试跑到全绿，工单写明步骤、测试文件和每个测试该打印的那一行。
  2a 的工单把代码抄在里面，错了九处，多数是抄录；2b 的做成补丁，零偏差。5.4 不执行它：
  把工单交给执行者——下面的 `executor` 子代理，任务就是工单的路径——然后停下。它的汇报
  会回到这个会话。
- **试跑要跑到改动够得着的地方（2026-12-08 定，owner 把决定交给了规划：「我只要最正确的
  决策」）。** 点名的测试文件是下限。工单动到格式版本号、校验器、回退规则，或 `package.json`
  里 `test` 脚本有不止一份文件会读到的东西时，一次性工作树里的试跑要把这个脚本整条跑一遍
  ——每条命令依次跑、遇败不停——并把过去同类改动动过的文件逐个跑过（`git log -S` 找得到
  上一次升版；`test/run-tests.ts` 与 `scripts/rust-validate-parity.mjs` 各有一处写死的
  「当前版本之后的一个版本」，跟着 `FORMAT_VERSION` 走）。`npm test` 在第一份红的文件就停，
  靠闸门去找过期测试是一次露一个：单元 7a 验收时为两项测试跑了三次闸门，整条链跑一遍本可以
  一次列全。验收那一次闸门留给已经过了这一遍的树。
- **`executor` 子代理做执行——默认走这条。** 它由 `.zcode/agents/executor.md` 定义。frontmatter
  里写着模型：`account:bigmodel-individual-coding-plan/GLM-5.3-Flash`——任一 `GLM-5.3-Flash`
  条目都是这个模型（闲时计划、高速卡那两个条目也算；`GLM-5.3-FlashX` 和 `GLM-5.3` 是别的
  模型），要换到别的条目就改那一行——还有 `injectAgentsMd: true`，所以这份文件在它的上下文
  里。它的对话是全新的，不带这个会话的任何东西，所以「长会话里切模型被服务商拒收」这件事
  不会发生。会话在启动时发现它的子代理：定义文件存在之前开的会话看不到它（「Agent type
  'executor' not found」，2026-12-02 量过）——开一个新会话，或者走下面手动的那条。它的模型
  由定义说了算；子代理没有 `ListModels`，所以写给它的工单不要让它做这项核对。项目里定义的
  子代理不能自己设权限模式：它的改动按这个会话的模式向 owner 请求。它拿到工单做的事：按步骤
  执行——只动工单点名的文件；代码和工单对不上就停下汇报，除非修法小、明显、而且在工单点名的
  文件之内（一处抄错的锚点、一个漏掉的 import）：那就改，并在汇报里逐条写下改了什么、为什么。
  修法出了这些文件、改变了工单的意思、或者拿不准，就停。不重新解释工单，也不为了让测试通过
  去改弱断言；只跑工单点名的单个测试文件，不跑全量门。不提交，不推送。步骤做完就停下汇报——
  汇报给 5.4，不是给 owner（子代理的汇报不会显示给 owner）：把要紧的转述给 owner。
- **手动——备选。** owner 把会话的模型切到 GLM-5.3-Flash，给一个新开的短会话指出工单。那一轮
  先自己核对模型——系统提示和 `ListModels` 一起看——然后按上面子代理的规矩做。要新会话，因为
  在很长的会话里切模型会被服务商拒收——2026-12-01 量过：439 条消息（约 121 万字符）的会话里，
  新模型上的第一个请求带着整份对话记录，服务商回的是错误 1210；60 个请求里，不带完整正文的
  56 个成功，带的 4 个都失败。
- **到了执行的时候是别的模型——包括 5.4——只提示、不执行：** 说出当前是哪个模型、工单在等
  GLM-5.3-Flash——子代理，或者 owner 切模型。只有 owner 坚持时才照做。
- **GLM-5.4 做验收。** 执行者汇报之后（或者 owner 切回来之后）：自己读 diff（执行那一轮的汇报
  只说明该看哪里，不是验证）、闸门跑一次、单元涉及编辑器的就在运行中的编辑器里实测、写台账、
  提交并推送。
- **验收的一轮可以直接补工单造成的编译错。** 闸门里的类型检查只在验收时跑——执行的一轮
  只跑单个测试文件——所以工单造成的类型错、编译错，最早就是在验收时被看见的。验收的一轮
  自己补上，在台账里记成工单的错，然后在补过的那棵树上把闸门跑一次。测试失败、或者工单
  把设计想错了，不算这一类：那是交给执行模型的新工单，除非 owner 另有吩咐。

这样分的理由：看错的工单推到 `main` 上，是唯一没法悄悄收回的错，所以执行的一轮不推送；
汇报不是验证，所以验收自己读 diff、自己跑门。「GLM-5.3-Flash」指任一 `GLM-5.3-Flash`
条目（闲时计划、高速卡那两个条目也算）——`GLM-5.3-FlashX` 和 `GLM-5.3` 是别的模型。
执行指改源码、测试和文档；回答问题、读代码、在 `scratch/` 下做测量属于规划和验收，在
5.4 上做。台账算验收。owner 坚持某一步就在当前模型上做时，照做，并说明是这么做的。

## 开发 compo 本身

- **本地参考**：首要参考源码（robbietilton/Compositor，MIT）的完整副本克隆在
  `../Compositor-ref`（本仓库的**兄弟目录**——见下方目录约定）。自行设计 Photoshop 对齐行为前
  先查它——其算法、UX 与命名即可执行规范（PSB 字段宽度、四角 DistortWarp、
  `editor/src/patchfill.ts` 的多尺度 PatchMatch 填充、`editor/src/smart.ts`
  的引导蒙版精修、`src/adjustments.ts` 的镜头畸变核均出自它）。
- **第二参考——PhotoCraft**（storytold/photocraft
  的无 blob 克隆，在 `../photocraft-ref`，MIT/Apache-2.0，Rust）：AI 生成的净室 Photoshop 复刻，
  alpha 品质——当**规范**读，绝不当依赖用，信任任何行为前先对真实文
  件验证。独特价值：`crates/psd`（完整 PSD 生态编解码——abr/atn/aco/
  grd/patterns——外加 PSD/PSB 写出器；是 Compositor 之外的第二意见）、
  `crates/compose`（33 种混合模式含 Reflect/Glow/Negation/Xor；16 种调整
  层）、`docs/control-protocol.md`（迄今最完整的"agent 驱动编辑器"规范
  ——注意其超时幂等语义与对话框驱动模型）、以及独立的
  **photocraft-corpus** 仓库（github.com/storytold/photocraft-corpus，
  克隆在 `../photocraft-corpus`；258 张真 Photoshop 生成的 oracle PSD：
  智能滤镜、图层样式、文字含 CJK、调整层 × RGB·Gray·CMYK·Lab ×
  8/16/32 位；sha256 钉定）——PSD 导入对齐的语料；门的 pin 是
  `b2e1dcb`（见 scripts/psd-oracle.ts），工作树保持在 pin 上。

  参考目录约定——一律用**相对兄弟路径**，换新电脑一条命令重建：

  ```sh
  git clone https://github.com/robbietilton/Compositor.git ../Compositor-ref
  git -C ../Compositor-ref checkout "$(git -C ../Compositor-ref tag -l | sort -V | tail -1)"  # 最新发布 tag
  git clone --filter=blob:none https://github.com/storytold/photocraft.git ../photocraft-ref
  git clone https://github.com/storytold/photocraft-corpus.git ../photocraft-corpus
  git -C ../photocraft-corpus checkout b2e1dcb                       # 导入门的 pin
  export COMPO_PSD_CORPUS=../photocraft-corpus/photoshop             # 神谕门读这个
  ```
- 提交前跑 `npm run typecheck`；`npm test` 必须保持全绿。typecheck 同时覆盖
  `src/`（Node）与 `editor/`（DOM）——两边都要绿。
- Rust 引擎：`npm run engine:build` 构建 `compo-rs`（TS 的 op 通道经它重放的原生绘画引擎，
  也是 `apply` / `prune` / `recipe` 的镜像），`npm run engine:wasm` 构建编辑器的绘画外壳，
  `npm run parity:rust` 跑让 TS 与 Rust 两个引擎给出同一个回答的闸门
  （ops、refineMask、卫生、fieldStrokes、校验——格式升版要动三处：src/types.ts 的
  `FORMAT_VERSION`、它在 engine-rs/src/validate.rs 里的孪生数，以及 src/types.ts 再往下的
  `version` 联合类型——已知版本都在那里；少了新的版本号，什么都写不进这个字段，而只有
  `npm run typecheck` 会说出来）。
- **提交和推送不用问**——owner 的长期指示（2026-11-24：“以后直接推送，不用问我”）。
  一项工作验证通过（typecheck 与测试全绿）后，当次就落到 `main` 并推送到 `origin`：
  不要停下来问，也不要留在侧分支上等回话。提交和推送是验收那一轮的事——GLM-5.4，见
  「哪个模型干什么」——从来不是执行那一轮的事。
- **100 MB 及以上的文件不进 git。** GitHub 拒收任何带着这种文件的整段历史，而
  `github.com/zwl467135974/compo` 是 Gitee 自己推过去的镜像（仓库镜像）——所以这么大的
  文件只做发布附件。`models/birefnet_lite.onnx`（109 MB）为此在 2026-12-11 离开了历史：
  620 个提交与 v0.4.0 起的每个标签都换了编号，旧编号在 owner 的机器上挂在
  `refs/backup/pre-rewrite-2026-12-11/` 下仍能查到。要用这一档，把发布页上的
  `compo-<v>-birefnet_lite.zip` 解到 `models/` 下。这里没有任何东西往 GitHub 推送。
- 编辑器：`npm run editor:dev` 在浏览器起编辑器，带仅开发期的文件 API
  （监狱限定仓库根，见 `editor/vite.config.ts`）；`npm run editor:build` 产出到
  `gui/`；`npm run gui` 跑 Tauri 壳（IPC 文件 IO 在 `src-tauri/src/main.rs`）。
  合成核心是双目标——`src/compose.ts` 里绝不 import node 专属模块。
- 渲染一致性闸门：浏览器编辑器与 CLI 渲染必须在语料
  （`cases/parity-opaque.compo`、`demo/sunset.compo`）上逐位一致——用
  `scripts/pixel-hash.cjs` / `scripts/pixel-diff.cjs` 比对。已知有界例外：
  图像层蒙版软边在 GPU/CPU 光栅器间可能差 ≤2/255（预乘舍入），文字字形的
  抗锯齿边缘在 canvas 与 Skia 文本光栅器间可能差 ≤32/255（仅边缘像素——
  字形内部逐位一致）；以 CLI 渲染为权威。深色深（16-bit/EXR）文档不经 canvas 合成——走共享纯 TS float
  遍历（`src/deepcompose.ts`），一致性按构造成立（抖动输出实测 0-diff）。
- **优先级（2026-10-13 拍板）：性能与功能优先，轻量其次，"人人装了就能用"
  是硬底线。** 能力追平是使命——能力不追平，轻量没有意义。硬底线：普通电脑
  安装即用——CPU 基线永远可用，不要求 GPU/驱动，无运行时下载、不依赖外部
  服务；重资产（模型等）随安装包内置，Tauri 壳内优先原生推理而非 wasm。
  引擎现状：像素用 `@napi-rs/canvas`（Skia），agent 面用 MCP SDK，ML 主体
  抠图经 `onnxruntime-node`（CLI/MCP）与 `onnxruntime-web` 的 /wasm 入口
  （编辑器）跑内置模型（`models/u2net.onnx` fp16 88 MB 是 CLI/MCP 默认，
  `u2netp` 4.6 MB 是兜底与编辑器 wasm 档；birefnet_lite 需显式 id 可选，且不在 git 里——
  它超过 GitHub 的单文件上限，见下面「100 MB 及以上的文件不进 git」），深色深（16-bit PNG /
  EXR 编解码、半浮点数学、float 合成器）为手写双目标、零图像库依赖——
  能买到真能力的新依赖欢迎加入。
- **当前阶段（2026-10-26 拍板，2026-10-29 收官——详见
  docs/ROADMAP.zh-CN.md「2026-10-26 阶段决策」）：核心冻结，交互层与
  agent 面各补到当前核心的 100%。** 两张缺口清单已全部落地（交互
  9/9、agent 4/4）；下一轮是同一节里的抬核心清单。超出本阶段的长期
  规则：新能力格式先行（agent 层免费获得）；编辑器交互算法与其 op
  同船发布；每次抬核心同步带 UI 入口，或明确标注仅 agent 可用。
- **两个引擎，一个先后（2026-11-28 定）。** 新能力先在 TS 引擎里做——先给 agent 面
  （一个 op 和它的格式），再做编辑器的界面——Rust 引擎带着的是它的镜像，靠对拍闸门
  （`npm run parity:rust`）保持同一个回答；Rust 的 MCP 保留。2026-11-01 的终态
  （"TS 引擎冻结为参照"）作废：TS 不冻结，它是开工的地方。一条还没做完的线——
  2026-11-28 这天是人脸线——先留在 TS 里做完，再谈它的 Rust 镜像。
- 修改 `manifest.json` 的保存内容意味着格式版本号提升，且同一提交内更新
  `docs/format.md` 与 `docs/format.zh-CN.md`。
- **文档双语**：英文文件是正本，旁边放 `*.zh-CN.md` 中文版（README、docs/、
  AGENTS、案例文档都要有）。两个版本必须在同一提交内一起改。
- 代码风格向周围看齐；注释解释约束，不做叙述。
