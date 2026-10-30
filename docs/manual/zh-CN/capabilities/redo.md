---
id: redo
kind: capability
status: done
family: basics
ui: 编辑 › 重做 (Ctrl+Shift+Z / Ctrl+Y)；工具栏/菜单的「重做」项
verify: compo validate <dir>
ps: 同 PS 的重做；差别：没有「逐步重做」的多级滑块，只有单一重做链。
---
# 重做

## 什么时候用

撤销后又想保留那一步：把刚被撤销的操作重新应用。

## 三步上手

1. 撤销一步（Ctrl+Z）
2. Ctrl+Shift+Z 或 Ctrl+Y 重做
3. 连续重做可一路回到撤销前的状态

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 一旦在撤销后做了新操作，重做栈会被清空
- 重做只针对「被撤销」的动作，不是任意历史

## 和 PS 的差别

同 PS 的重做；差别：没有「逐步重做」的多级滑块，只有单一重做链。

## 验证

```
compo validate <dir>
```
