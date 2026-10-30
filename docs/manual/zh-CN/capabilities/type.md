---
id: type
kind: capability
status: done
family: draw-type
ui: 工具栏「文字」(T)，点击画布输入；选项栏调字体/字号/颜色
verify: compo validate <dir>
ps: 同 PS 的文字工具；差别：**没有文字 op**，agent 只能读 TextSpec，不能新建文字层。
---
# 文字

## 什么时候用

标题、说明、排版。文字层保留 TextSpec，可以再打开改内容，不是一次性栅格。

## 三步上手

1. 选文字工具，点击画布
2. 输入内容，选项栏调样式
3. 按 Esc 或切工具提交

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 文字层导出时才栅格化，之前一直可改
- 换字体后行宽会变，重新检查换行

## 和 PS 的差别

同 PS 的文字工具；差别：**没有文字 op**，agent 只能读 TextSpec，不能新建文字层。

## 验证

```
compo validate <dir>
```
