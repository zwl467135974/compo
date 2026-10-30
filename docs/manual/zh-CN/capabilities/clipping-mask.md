---
id: clipping-mask
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层 › 剪贴到下层；面板底部剪贴按钮
verify: compo validate <dir>
ps: 同 PS 的剪贴蒙版；差别：剪贴关系存在 clipTo 字段里，重排后可能指向别的层。
---
# 剪贴蒙版

## 什么时候用

让上层只出现在下层的形状里：给文字贴图、给产品上色。

## 三步上手

1. 把要贴的层放在基底上方
2. 图层 › 剪贴到下层
3. 基底移动，剪贴内容跟着走

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 基底必须是像素层，调整层不能当基底
- 剪贴链可以跨组，跨组时容易看不出基底是谁

## 和 PS 的差别

同 PS 的剪贴蒙版；差别：剪贴关系存在 clipTo 字段里，重排后可能指向别的层。

## 验证

```
compo validate <dir>
```
