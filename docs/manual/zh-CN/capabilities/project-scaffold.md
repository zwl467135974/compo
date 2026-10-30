---
id: project-scaffold
kind: capability
status: done
family: files
tool: compo_new
ui: agent：`compo new <dir> --width W --height H`，或 MCP `compo_new`
verify: compo new /tmp/manual-new --width 64 --height 64
ps: PS 的「新建文档」；差别：这是纯 CLI/MCP 的脚手架，没有 UI 对话框以外的选项（色彩模式等）。
---
# 新建空工程（agent）

## 什么时候用

批量任务的第一步：先建一个尺寸正确的空工程，再往里加层。

## 三步上手

1. `compo new out --width 1920 --height 1080`
2. 用 `compo apply` 加层
3. `compo validate` 确认结构

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 目录已存在且非空会拒绝，避免覆盖
- 尺寸是整数像素，不支持物理单位

## 和 PS 的差别

PS 的「新建文档」；差别：这是纯 CLI/MCP 的脚手架，没有 UI 对话框以外的选项（色彩模式等）。

## 验证

```
compo new /tmp/manual-new --width 64 --height 64
```
