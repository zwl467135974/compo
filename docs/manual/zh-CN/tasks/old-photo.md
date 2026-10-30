---
id: old-photo
kind: task
status: done
family: retouch
ui: 修复画笔 + 图章 + 黑白/曲线调整层
verify: compo probe <dir> --at 320,240
ps: PS 有 Neural Filters 的「照片修复」；我们没有 AI 修复，纯手工。
---
# 旧照修复

## 什么时候用

划痕、折痕、褪色：先修结构，再修色调。

## 步骤

1. 复制层，放大到 200% 找划痕
2. 修复画笔逐条修
3. 图章补大面积缺失
4. 曲线找回对比，黑白去色偏

## 常见失败

- 修复画笔在低对比区域会留灰块
- 先去色再修，划痕更容易看见

## 和 PS 的差别

PS 有 Neural Filters 的「照片修复」；我们没有 AI 修复，纯手工。

## 验证

```
compo probe <dir> --at 320,240
```
