# compo 手册 —— 一份源，三种投影

产品不模仿 Photoshop，所以 PS 知识不能当默认前置。这个目录是产品自己的语言：
每个能力是什么、什么时候用、和 PS 差在哪、怎么验证它真的生效了。

它同时也是 agent 的 skill 语料。一页只写一次，三种读法：

| 投影 | 读者 | 由谁产出 |
|---|---|---|
| 手册页 | 人 | 就是这份文件，直接读 |
| 应用内帮助 | 编辑器里的用户 | `editor/src/help.ts`——打包同一批 Markdown，帮助 › 操作手册 (F1) |
| agent skill | agent | `npm run manual:build` → `skills/<id>.md` + `skills/index.json` |
| PS 对照索引 | 从 PS 迁过来的用户 | 每页的 `ps:` 字段，同一次构建收集 |

没有任何内容写两遍。唯一手写的产物是 Markdown 页。

## 目录

```
docs/manual/
  README.md            本文件（约定、闸门、怎么做完）
  en/                  英文页（canonical）
    concepts.md
    capabilities/<id>.md
    tasks/<id>.md
  zh-CN/               中文页（界面语言）
    concepts.md
    capabilities/<id>.md
    tasks/<id>.md
  assets/              截图、前后对比图（两种语言共用）
skills/                生成的——不要手改
```

## 页面解剖

一个能力页固定八节，顺序不变。构建脚本机械抽取其中五节，其余靠人写。

```md
---
id: cut-subject
kind: capability          # concept | capability | task
status: done              # stub | draft | done
op: cut_subject           # 与 tool 二选一
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选择 › 选区 → 图层蒙版
verify: compo probe --subject <layerId>
ps: 选择主体 / 选择并遮住
---
# 智能抠图

一句话：产出什么，以及它**不**做什么。

## 什么时候用
## 三步上手
## 参数怎么选
## 常见坑
## 和 PS 的差别
## 验证
```

`op` 和 `tool` 是二选一：走 ops 面的能力写 op，只存在于 MCP 工具或只存在于
编辑器里的写 tool。`manual:check` 会在源码里找不到这个 op/tool 时直接失败——
所以改了 op 名字，旧页面藏不住。

## 写作规则

1. **任务优先，不是功能优先。** 标题回答的是"我什么时候会用到它"，不是
   "它是什么"。PS 教程全是功能优先，所以你真有一个活儿要干的时候反而搜不到。
2. **每页以可验证收尾。** `## 验证` 放一条能断言的命令（通常是 `compo probe`）。
   验证不了的教程只是博客。
3. **截图来自 harness，不是人截的屏。** `npm run tasks:ui` 驱动真实界面，
   产物落在 `scratch/ui-tasks/`，挑相关帧拷进 `docs/manual/assets/`。
   文档跟着产品走，不跟着谁的记忆走。
4. **PS 只作为差异出现。** 不要复述我们没有的 PS 功能；缺的功能进
   `docs/ROADMAP.md`，不进这里。
5. **把代价写出来。** 每个能力都有取舍（更慢、破坏性、要模型、丢精度）。
   写进页面——这是用户真正会信的部分。

## 覆盖与闸门

```
npm run manual:check      # frontmatter 合法 + 每个 op/tool 存在 + skills 是最新的
npm run manual:build      # 从页面重新生成 skills/ 和 ps-index.md
npm run manual:coverage   # 还有哪些 op/tool 没有页面
npm run manual:ui         # ui:/步骤 里的每个「标签」都能在编辑器源码里找到
npm run manual:verify     # 逐页跑 verify: 命令（对 fixture 工程）
```

`manual:check` 是防止这份文档烂掉的闸门。以下情况直接失败：

- 页面里的 `op`/`tool` 在 `src/ops.ts` / `src/mcp.ts` 里不存在
- 页面缺 `id`、`kind`、`status`、`ui`、`verify`
- `status: done` 的页面 `verify` 为空
- `skills/` 与页面不同步

`manual:verify` 补上文字验证不了的那一环：每个 `status: done` 页面的命令都会
在 `demo/sunset.compo` 上真跑一遍（可用 `--fixture` 换工程）。probe 的输出会被
解析而不只是看退出码：点或区域越界、缺 coverage、`validate` 没报 OK，都算该页
失败。

页面还可以声明 `scenario:`——`docs/manual/scenarios/` 下的一组 ops，先在
fixture 的副本上执行再跑命令——和 `expect:`——`point[i].r>200;point[i].a==0`
这类对 probe JSON 的断言。目前 5 页带场景（区域蒙版、路径蒙版、画笔描边、
图层操作），其余是普通探针。场景把"命令能跑"变成"能力真的做到了页面写的
那件事"。

`manual:ui` 是逐页检查的另一半：`ui:` 和步骤里每个「标签」都必须在编辑器源码
（`editor/index.html` + `editor/src/*.ts`）里逐字出现。编出来的菜单项在这里
被抓住，而不是等读者几个月后发现。

## 怎么做完 —— 9 个家族，68 页，24 条配方

工作量是有限的。每个能力页属于一个家族，每个家族共用模板、截图集和审阅人。

| # | 家族 | 页数 | 配方 | 事实来源 |
|---|---|---|---|---|
| 0 | 基础操作（导航/文档/取色） | 8 | 0 | `index.html` 工具栏、`main.ts` 菜单、`navigator.ts` |
| 1 | 选择与蒙版 | 8 | 3 | `selection.ts`、`smart.ts`、`ml-subject.ts`、`setMask`/`cleanMatte` |
| 2 | 图层、组、混合 | 8 | 3 | `document.ts`、`layers-panel.ts`、24 种混合模式 |
| 3 | 影调与色彩 | 8 | 3 | `adjustments.ts`、27 种调整、`camera-raw.ts` |
| 4 | 修图与修复 | 7 | 3 | `clone.ts`、`heal.ts`、`patchfill.ts`、`cleanMatte` |
| 5 | 绘制、文字、形状 | 9 | 3 | `tools2d.ts`、`text-tool.ts`、`text-warp.ts`、`shape.ts` |
| 6 | 滤镜与特效 | 8 | 3 | `effects.ts`、`pblur.ts`、`lens-effects.ts`、`distort.ts` |
| 7 | 文件、导入、导出 | 6 | 3 | `psd.ts`、`psb.ts`、`pdf.ts`、`gif.ts`、`rawheif.ts`、`psd-write.ts` |
| 8 | 批量与 agent | 6 | 3 | `ops.ts`、`cli.ts`、`mcp.ts`、`batch` |
| | **合计** | **74** | **24** | |

一个家族算做完的条件：每页 `status: done`、每页的 `verify` 在真实工程上跑绿、
`manual:coverage` 对该家族报零缺失、中英两份都在。

顺序有讲究：先 0（新手入口），再 1 → 2 → 3（任何活儿都要用的三件事），再 4 → 5 → 6（手艺），
最后 7 → 8（管道，基本是机械活）。

## 当前状态

已完成：74/74 能力页、24/24 配方、中英双份（196 个页面文件）、100 个生成的
skill 文件、PS 对照索引，以及应用内帮助面板（帮助 › 操作手册，F1）。
`manual:coverage` 报 22/22 个 op、8/8 个 MCP 工具；`manual:ui` 每个引用的界面
标签都能在源码里找到；`manual:verify` 98/98 页跑绿（27 次唯一执行），且解析
输出做断言，其中 5 页跑的是真实场景而不只是探针。
