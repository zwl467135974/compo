---
id: cli-batch
kind: capability
status: done
family: batch
ui: `compo batch <script.json>`，脚本是 [{new},{apply},{render}...]
verify: compo validate <dir>
ps: PS 的「批处理 + 动作」；差别：脚本是 JSON，不依赖 PS 进程。
---
# 流水线：compo batch

## 什么时候用

几十上百张图的同一条产线：建工程 → 改 → 导出，一个进程跑完。

## 三步上手

1. 写 script.json，列出每步
2. `compo batch script.json`
3. 检查每步的产物与退出码

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 单步失败会停在那一步，不会静默跳过
- 大批量注意内存，必要时分批

## 和 PS 的差别

PS 的「批处理 + 动作」；差别：脚本是 JSON，不依赖 PS 进程。

## 验证

```
compo validate <dir>
```
