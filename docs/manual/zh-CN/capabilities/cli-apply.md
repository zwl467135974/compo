---
id: cli-apply
kind: capability
status: done
family: batch
tool: compo_apply
ui: `compo apply <dir> <ops.json | ->`；MCP `compo_apply`
verify: compo validate <dir>
ps: PS 的「动作/批处理」；差别：ops 是数据不是录制，可复现、可版本控制。
---
# 批量编辑：compo apply

## 什么时候用

一次提交一批结构改动，要么全成要么全不改。agent 的主要编辑入口。

## 三步上手

1. 写一个 ops 数组
2. `compo apply dir ops.json`
3. `compo validate` + `compo probe` 验证

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 任何一个 op 失败，整批回滚
- 引用不存在的图层 id 会直接失败

## 和 PS 的差别

PS 的「动作/批处理」；差别：ops 是数据不是录制，可复现、可版本控制。

## 验证

```
compo validate <dir>
```
