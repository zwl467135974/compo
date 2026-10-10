# 编写 compo 项目（供 AI agent 与脚本参考）

[English](writing-compo-files.md) | 中文

一个 compo 项目（`.compo`）是 PNG 图层图片加 `manifest.json` 的目录。任何能写
文件的东西都能构建或编辑它，compo 编辑器会随文件变化实时更新打开的画布。
不涉及任何插件或 API。schema 见 [format.zh-CN.md](format.zh-CN.md)；本页是
写入侧契约。

## 试一试

1. 在 compo 编辑器里打开一个项目（`npm run gui`，新建/打开一个画布）。
2. 让能操作本机文件的 AI agent：
   > 阅读 compo 仓库的 docs/writing-compo-files.zh-CN.md，然后在 <项目目录>
   > 设计一个氛围感夜景。分步进行，一次只加一两层。
3. 盯着画布——每次写入约 1.5 秒内落地。

## 包结构

```
scene.compo/
├── manifest.json
└── images/
    ├── sun.png           图层像素
    └── sun.mask.png      蒙版（可选，灰度：白 = 显现）
```

## 重要的规则

破坏任何一条，编辑器都会拒绝该文件（打开的画布保持原样）：

- **合法 JSON、合法 schema。** `format: "compo-project"`、`version: 1|2`，
  每个图层 `id` 唯一，引用的每张图都在 `images/` 里。
- **像素先行。** 先把新增/修改的 PNG 写进 `images/`，再写 manifest，且必须
  原子：先写 `manifest.json.tmp`，再重命名覆盖 `manifest.json`。重命名是
  原子的——读取者要么看到旧 manifest、要么看到新 manifest，绝不会读到一半。
- **图层 id 即身份。** 编辑既有图层时保持 id 稳定——覆盖它的 PNG（同路径），
  图层就在原位、在栈中原位置更新。不要复用已删除图层的 id。
- **渲染是确定性的。** 混合模式与调整严格遵循 [format.zh-CN.md](format.zh-CN.md)；
  CLI 的 `compo render` 产生权威的合成 PNG。用 `compo probe`（精确像素/
  区域统计）验证你的工作，而不是视觉模型。
- **变更走 ops。** `compo apply <dir> <ops.json>`（或 MCP 工具 `compo_apply`）
  会验证完整结果并原子保存——坏批次什么都不改。手写 manifest.json 允许，
  但有风险。

## 打开中的编辑器会做什么

- 它约每半秒轮询一次 manifest；人类没有未保存编辑时，外部变更在约 1.5 秒内
  被采纳（缩放/滚动/选区保留；撤销历史重置，如同重新打开）。
- **如果人类有未保存编辑，编辑器会弹窗询问**——绝不静默覆盖其工作。取消则
  保留其版本；外部变更被忽略，直到下一次外部写入。
- 加载失败的写入被忽略，直到下一次变更——随后修正的错误仍会显示。
- 变更检测基于 manifest 内容与图像文件。如果你用字节数完全相同的图像替换，
  请同时改动 manifest（例如重命名图层）。

## 蒙版、调整、组、效果

- 挂蒙版：`"mask": { "file": "<id>.mask.png", "enabled": true,
  "linked": true }` ——灰度、白显现、与图层图像同尺寸。
- 调整图层携带 `"adjustment": { "type": ..., ... }`，影响其下方（组内）的
  一切。全部 11 种及其范围见 [format.zh-CN.md](format.zh-CN.md)。
- 组：`"isGroup": true` 标记 + 紧随其上、带 `"parentId"` 的子图层；组的
  opacity 乘进每个子层（直通）。
- 图层效果、剪贴（`clipTo`）、op 面（`importImage`、`fill`、
  `replaceImage` 等）：见 [format.zh-CN.md](format.zh-CN.md)。
