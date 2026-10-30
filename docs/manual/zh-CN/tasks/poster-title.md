---
id: poster-title
kind: task
status: done
family: draw-type
ui: 文字工具 (T) → 变形文字 (⌒) → 图层效果
verify: compo probe <dir> --region 100,80,300,120
ps: 同 PS 的文字 + 变形；差别：没有段落样式和 OpenType 替代字形。
---
# 海报标题排版

## 什么时候用

一张海报的标题要占住画面，又不能压住主体。

## 步骤

1. 先定版心，再定字号
2. 输入标题，调字距
3. 需要弧度用变形文字
4. 加投影/描边保证可读

## 常见失败

- 标题太长先改文案，不要硬压字距
- 变形后行距会变，重新检查换行

## 和 PS 的差别

同 PS 的文字 + 变形；差别：没有段落样式和 OpenType 替代字形。

## 验证

```
compo probe <dir> --region 100,80,300,120
```
