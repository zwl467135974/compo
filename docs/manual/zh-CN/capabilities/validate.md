---
id: validate
kind: capability
status: done
family: batch
ui: `compo validate <dir>`
verify: compo validate <dir>
ps: PS 没有等价命令；差别：结构可被机器验证，这是批量流程能自动化的前提。
---
# 结构校验：compo validate

## 什么时候用

改完结构后的体检：一次列出所有问题，不是遇到第一个就停。

## 三步上手

1. 改完结构跑一次
2. 按报告逐条修
3. 修完再跑，直到干净

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 它校验结构和资产，不校验“好不好看”
- 图片缺失/尺寸不符会在这里暴露

## 和 PS 的差别

PS 没有等价命令；差别：结构可被机器验证，这是批量流程能自动化的前提。

## 验证

```
compo validate <dir>
```
