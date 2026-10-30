---
id: remove-subject
kind: capability
status: done
family: retouch
tool: compo_cut_subject
ui: 滤镜 › 移除主体（内容感知填充）
verify: compo probe <dir> --region 200,160,200,160
ps: PS 是「选择主体 → 内容感知填充」两步；我们合成一个命令，agent 用 `compo cut-subject` + `heal` 组合。
---
# 移除主体

## 什么时候用

一键去掉画面里的人或物：先抠出主体，再用内容感知填掉它占的位置。

## 三步上手

1. 选中图层
2. 滤镜 › 移除主体
3. 检查边缘，必要时在蒙版上补两笔

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 主体后面的背景很复杂时，洞补不干净
- 主体贴边时先扩画布

## 和 PS 的差别

PS 是「选择主体 → 内容感知填充」两步；我们合成一个命令，agent 用 `compo cut-subject` + `heal` 组合。

## 验证

```
compo probe <dir> --region 200,160,200,160
```
