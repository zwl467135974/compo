---
id: agent-surface
kind: capability
status: done
family: batch
tool: compo_manifest
ui: MCP：compo_new / manifest / apply / cut_subject / render / export_psd / status / probe
verify: compo validate <dir>
ps: PS 没有 agent 面；差别：桌面和 agent 共享同一套能力，只有效率不同。
---
# agent 工具面

## 什么时候用

8 个工具覆盖一个完整闭环：建、读、改、抠、出图、交付、查状态、验。

## 三步上手

1. `compo_manifest` 读结构与 id
2. `compo_apply` 改，带 opId
3. `compo_render` + `compo_probe` 验收

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 改结构一律走 apply，不要手写 manifest.json
- 图层用 id 引用，不要用名字

## 和 PS 的差别

PS 没有 agent 面；差别：桌面和 agent 共享同一套能力，只有效率不同。

## 验证

```
compo validate <dir>
```
