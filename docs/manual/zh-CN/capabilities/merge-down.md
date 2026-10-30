---
id: merge-down
kind: capability
status: done
family: layers-blend
ui: 图层 › 合并向下
verify: compo validate <dir>
ps: 同 PS 的向下合并；差别：没有「合并可见图层」。
---
# 向下合并

## 什么时候用

确定两层不再分开编辑、要减少图层数时。

## 三步上手

1. 选中上层
2. 图层 › 合并向下
3. 合并结果继承下层的名字和位置

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 合并会把混合模式和效果烘进像素，不可逆
- 合并调整层会把它烘平，之后不能再调

## 和 PS 的差别

同 PS 的向下合并；差别：没有「合并可见图层」。

## 验证

```
compo validate <dir>
```
